import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import App from "./App";

// Lab bridges, instruments, the message log and unmatched results. All data is synthetic.
const auth = vi.hoisted(() => ({ session: null }));
vi.mock("./lib/auth", async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    authClient: {
      useSession: () => ({ data: auth.session, isPending: false }),
      signIn: { email: vi.fn() },
      signOut: vi.fn(),
    },
  };
});

const api = vi.hoisted(() => ({}));
vi.mock("./lib/api", async (importOriginal) => {
  const real = await importOriginal();
  Object.assign(api, {
    fetchUnmatchedCount: vi.fn(),
    fetchBridges: vi.fn(),
    createBridge: vi.fn(),
    newPairingCode: vi.fn(),
    revokeBridge: vi.fn(),
    fetchInstruments: vi.fn(),
    createInstrument: vi.fn(),
    updateInstrument: vi.fn(),
    fetchPanels: vi.fn(),
    fetchMessages: vi.fn(),
    fetchMessage: vi.fn(),
    fetchMessageRaw: vi.fn(),
    fetchUnmatched: vi.fn(),
    reprocessUnmatched: vi.fn(),
    assignUnmatched: vi.fn(),
    discardUnmatched: vi.fn(),
  });
  return { ...real, ...api };
});

const as = (role) => {
  auth.session = {
    user: {
      id: `u-${role}`,
      name: `Test ${role}`,
      email: `${role}@lab.test`,
      role,
      twoFactorEnabled: true,
    },
  };
};
const renderAt = (path) => {
  window.history.pushState({}, "", path);
  return render(<App />);
};

const bridge = {
  _id: "b1",
  name: "Bench PC",
  paired: true,
  lastSeenAt: new Date().toISOString(),
  status: { pending: 0 },
  instruments: 1,
};
const cbc = {
  code: "CBC",
  name: "Blood count",
  analytes: [
    { key: "Hemoglobin", label: "Hemoglobin" },
    { key: "MCV", label: "MCV" },
  ],
};
const instrument = {
  _id: "i1",
  name: "Hema 1",
  bridge: "b1",
  bridgeName: "Bench PC",
  bridgeLastSeenAt: new Date().toISOString(),
  driver: "hl7",
  transport: { kind: "tcp-server", host: "", port: 5100 },
  resultMode: "draft",
  qcPrefixes: ["QC"],
  codeMap: [],
  active: true,
  connection: { state: "connected", detail: "" },
};

beforeEach(() => {
  vi.clearAllMocks();
  api.fetchUnmatchedCount.mockResolvedValue({ open: 2, emrOrders: 0 });
  api.fetchBridges.mockResolvedValue([bridge]);
  api.fetchInstruments.mockResolvedValue([instrument]);
  api.fetchPanels.mockResolvedValue([cbc]);
});

describe("lab bridges", () => {
  test("adding a bridge shows its pairing code once, with the commands to run", async () => {
    as("admin");
    api.createBridge.mockResolvedValue({
      bridge: { _id: "b2", name: "Chem PC" },
      code: "ABCD-EFGH-JKMN",
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    });
    renderAt("/admin/bridges");
    expect(await screen.findByText("Bench PC")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Chem PC" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add bridge" }));
    expect(await screen.findByText("ABCD-EFGH-JKMN")).toBeInTheDocument();
    expect(api.createBridge).toHaveBeenCalledWith("Chem PC");
    expect(
      screen.getByText(/npm run bridge -- pair --url .* --code ABCD-EFGH-JKMN/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText("ABCD-EFGH-JKMN")).not.toBeInTheDocument();
  });

  test("the nav shows how many results wait to be matched", async () => {
    as("technician");
    renderAt("/instruments");
    const link = await screen.findByRole("link", {
      name: /Instruments.*2 analyzer results wait/,
    });
    expect(link).toHaveAttribute("href", "/instruments");
  });
});

describe("instruments", () => {
  test("everyone sees the connection; only admins can edit", async () => {
    as("technician");
    renderAt("/instruments");
    expect(await screen.findByText("Hema 1")).toBeInTheDocument();
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("Bridge listens on port 5100")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add instrument" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Edit" }),
    ).not.toBeInTheDocument();
  });

  test("an admin maps an analyzer code to one result", async () => {
    as("admin");
    api.updateInstrument.mockResolvedValue(instrument);
    renderAt("/instruments");
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Add code" }));
    fireEvent.change(within(dialog).getByLabelText("Code"), {
      target: { value: "HGB" },
    });
    await waitFor(() =>
      expect(
        within(dialog).getAllByRole("option", { name: "CBC · Blood count" })
          .length,
      ).toBeGreaterThan(0),
    );
    fireEvent.change(within(dialog).getByLabelText("Test"), {
      target: { value: "CBC" },
    });
    fireEvent.change(within(dialog).getByLabelText("Result"), {
      target: { value: "Hemoglobin" },
    });
    fireEvent.click(within(dialog).getByLabelText(/Straight to review/));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateInstrument).toHaveBeenCalled());
    expect(api.updateInstrument).toHaveBeenCalledWith("i1", {
      name: "Hema 1",
      bridge: "b1",
      driver: "hl7",
      hostQuery: false,
      transport: { kind: "tcp-server", host: "", port: 5100 },
      resultMode: "review",
      qcPrefixes: ["QC"],
      active: true,
      codeMap: [{ code: "HGB", panel: "CBC", analyte: "Hemoglobin" }],
    });
  });
});

test("an ASTM analyzer on a serial port, answering host queries", async () => {
  as("admin");
  api.updateInstrument.mockResolvedValue(instrument);
  renderAt("/instruments");
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const dialog = await screen.findByRole("dialog");
  // HL7 analyzers can ask too (QBP^Q11).
  expect(
    within(dialog).getByLabelText(/Answer host queries/),
  ).toBeInTheDocument();
  fireEvent.change(within(dialog).getByLabelText("Protocol"), {
    target: { value: "astm" },
  });
  fireEvent.click(within(dialog).getByLabelText("Serial cable"));
  expect(within(dialog).queryByLabelText("Port")).toHaveAttribute(
    "placeholder",
    "/dev/ttyUSB0",
  );
  fireEvent.change(within(dialog).getByLabelText("Port"), {
    target: { value: "COM3" },
  });
  fireEvent.change(within(dialog).getByLabelText("Data bits"), {
    target: { value: "7" },
  });
  fireEvent.change(within(dialog).getByLabelText("Parity"), {
    target: { value: "even" },
  });
  fireEvent.click(within(dialog).getByLabelText(/Answer host queries/));
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(api.updateInstrument).toHaveBeenCalled());
  expect(api.updateInstrument.mock.calls.at(-1)[1]).toMatchObject({
    driver: "astm",
    hostQuery: true,
    transport: {
      kind: "serial",
      path: "COM3",
      baudRate: 9600,
      dataBits: 7,
      parity: "even",
      stopBits: 1,
    },
  });
});

describe("message log", () => {
  const message = {
    _id: "m1",
    createdAt: new Date().toISOString(),
    channel: "instrument",
    instrumentName: "Hema 1",
    status: "unmatched",
    reason: "No order has this accession or barcode",
    specimenIds: ["LOST-1"],
    accessions: [],
    counts: { results: 2, matched: 0, unmatched: 2, qc: 0 },
    type: "ORU^R01",
    controlId: "C1",
    sender: "HEMA|LAB",
  };
  const detail = {
    message,
    summary: {
      parts: [
        {
          specimenIds: ["LOST-1"],
          test: "CBC",
          results: [
            {
              code: "718-7",
              name: "Hemoglobin",
              value: "13.4",
              unit: "g/dL",
              status: "F",
            },
          ],
        },
      ],
    },
    unmatched: [],
  };

  test("the list and a message’s results; the raw text is for admins only", async () => {
    as("technician");
    api.fetchMessages.mockResolvedValue({ messages: [message], more: false });
    api.fetchMessage.mockResolvedValue(detail);
    renderAt("/messages");
    expect(await screen.findByText("LOST-1")).toBeInTheDocument();
    expect(
      screen.getByText("0 of 2 matched · 2 unmatched"),
    ).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("table")).getAllByRole("link")[0]);
    expect(await screen.findByText("13.4")).toBeInTheDocument();
    expect(
      screen.getByText("No order has this accession or barcode"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Show raw message" }),
    ).not.toBeInTheDocument();
  });

  test("an admin can open the raw message", async () => {
    as("admin");
    api.fetchMessage.mockResolvedValue(detail);
    api.fetchMessageRaw.mockResolvedValue("MSH|^~\\&|HEMA\rOBR|1||LOST-1");
    renderAt("/messages/m1");
    fireEvent.click(
      await screen.findByRole("button", { name: "Show raw message" }),
    );
    expect(await screen.findByText(/OBR\|1\|\|LOST-1/)).toBeInTheDocument();
    expect(api.fetchMessageRaw).toHaveBeenCalledWith("m1");
  });

  test("filters go into the address and the request", async () => {
    as("technician");
    api.fetchMessages.mockResolvedValue({ messages: [], more: false });
    renderAt("/messages?instrument=i1");
    await waitFor(() =>
      expect(api.fetchMessages).toHaveBeenCalledWith({ instrument: "i1" }),
    );
    await screen.findByRole("option", { name: "Hema 1" });
    fireEvent.change(screen.getByLabelText("Outcome"), {
      target: { value: "unmatched" },
    });
    await waitFor(() =>
      expect(api.fetchMessages).toHaveBeenLastCalledWith({
        instrument: "i1",
        status: "unmatched",
      }),
    );
    expect(window.location.search).toContain("status=unmatched");
  });
});

describe("unmatched results", () => {
  const item = {
    _id: "u1",
    message: "m1",
    createdAt: new Date().toISOString(),
    instrumentName: "Hema 1",
    specimenId: "LOST-1",
    results: [{ code: "718-7", value: "13.4", unit: "g/dL" }],
    reason: "No order has this accession or barcode",
    status: "open",
  };

  test("try again, send to an order, discard", async () => {
    as("technician");
    api.fetchUnmatched.mockResolvedValue([item]);
    api.reprocessUnmatched.mockResolvedValue({
      matched: false,
      code: "order_not_found",
      message: "No order has this accession or barcode",
    });
    api.assignUnmatched.mockResolvedValue({
      matched: true,
      accession: "261211-0001",
    });
    api.discardUnmatched.mockResolvedValue({ ok: true });
    renderAt("/unmatched");
    expect(await screen.findByText("718-7 13.4 g/dL")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByText(
        "Still not matched: No order has this accession or barcode",
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Send to order" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Accession"), {
      target: { value: " 261211-0001 " },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Send to order" }),
    );
    await waitFor(() =>
      expect(api.assignUnmatched).toHaveBeenCalledWith("u1", "261211-0001"),
    );
    expect(
      await screen.findByText("Results sent to 261211-0001."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    const reason = await screen.findByRole("dialog");
    fireEvent.change(within(reason).getByLabelText(/Reason/), {
      target: { value: "Tube broke" },
    });
    fireEvent.click(within(reason).getByRole("button", { name: "Discard" }));
    await waitFor(() =>
      expect(api.discardUnmatched).toHaveBeenCalledWith("u1", "Tube broke"),
    );
  });
});
