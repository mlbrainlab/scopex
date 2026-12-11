import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { t } from "../i18n";
import {
  createInstrument,
  errorMessage,
  fetchBridges,
  fetchInstruments,
  fetchPanels,
  updateInstrument,
} from "../lib/api";
import { authClient } from "../lib/auth";
import { formatDateTime } from "../lib/lis";
import StatusBadge, { CONNECTION_TONES } from "../components/StatusBadge";
import Drawer from "../components/Drawer";
import { useToast } from "../components/Toast";

// Analyzers and how each is connected, as its bridge last reported. Admins
// add and change them; the bridge picks up a change within a few seconds.
export default function InstrumentsPage() {
  const { data: session } = authClient.useSession();
  const isAdmin = session?.user.role === "admin";
  const [instruments, setInstruments] = useState(null);
  const [error, setError] = useState(false);
  // The instrument being edited: an object, or {} for a new one.
  const [editing, setEditing] = useState(null);

  const load = useCallback(
    () => fetchInstruments().then(setInstruments, () => setError(true)),
    [],
  );
  useEffect(() => {
    load();
  }, [load]);

  return (
    <>
      <div className="page-header">
        <div>
          <h1>{t("instruments.title")}</h1>
          <p className="page-lede">{t("instruments.lede")}</p>
        </div>
        <div className="header-actions">
          <Link to="/messages" className="btn btn-ghost">
            {t("nav.messages")}
          </Link>
          <Link to="/unmatched" className="btn btn-ghost">
            {t("nav.unmatched")}
          </Link>
          <Link to="/interfaces" className="btn btn-ghost">
            {t("nav.interfaces")}
          </Link>
          {isAdmin && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setEditing({})}
            >
              {t("instruments.add")}
            </button>
          )}
        </div>
      </div>

      {error && <p className="banner banner-error">{t("common.failed")}</p>}
      {!instruments && !error && <p className="muted">{t("common.loading")}</p>}
      {instruments?.length === 0 && (
        <p className="empty">
          {t("instruments.none")} {isAdmin && t("instruments.noneAdmin")}
        </p>
      )}
      {instruments?.length > 0 && (
        <section className="card table-card">
          <div className="table-scroll">
            <table className="table table-cards">
              <thead>
                <tr>
                  <th scope="col">{t("instruments.name")}</th>
                  <th scope="col">{t("instruments.connection")}</th>
                  <th scope="col">{t("instruments.link")}</th>
                  <th scope="col">{t("instruments.results")}</th>
                  <th scope="col">
                    <span className="visually-hidden">
                      {t("common.actions")}
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {instruments.map((i) => (
                  <tr
                    key={i._id}
                    className={i.active ? undefined : "row-muted"}
                  >
                    <td data-label={t("instruments.name")}>
                      <strong>{i.name}</strong>
                      <span className="muted small block">
                        {t("instruments.via", { bridge: i.bridgeName })} ·{" "}
                        {t(`instruments.driver.${i.driver}`)}
                      </span>
                    </td>
                    <td data-label={t("instruments.connection")}>
                      <Connection instrument={i} />
                    </td>
                    <td data-label={t("instruments.link")} className="small">
                      {linkText(i.transport)}
                    </td>
                    <td data-label={t("instruments.results")} className="small">
                      {t(`instruments.mode.${i.resultMode}`)}
                    </td>
                    <td>
                      <div className="row-actions">
                        <Link
                          className="btn btn-ghost btn-sm"
                          to={`/messages?instrument=${i._id}`}
                        >
                          {t("nav.messages")}
                        </Link>
                        {isAdmin && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setEditing(i)}
                          >
                            {t("common.edit")}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {isAdmin && (
        <InstrumentDrawer
          instrument={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
    </>
  );
}

function linkText(transport) {
  if (!transport) return "";
  if (transport.kind === "serial")
    return t("instruments.serialOn", {
      path: transport.path,
      baudRate: transport.baudRate,
    });
  return transport.kind === "tcp-client"
    ? t("instruments.connectsTo", {
        host: transport.host,
        port: transport.port,
      })
    : t("instruments.listensOn", { port: transport.port });
}

// The connection as last reported; "not reporting" when the bridge has
// been quiet for two minutes.
function Connection({ instrument: i }) {
  if (!i.active)
    return <span className="muted small">{t("instruments.inactive")}</span>;
  if (i.bridgeRevoked)
    return (
      <span className="muted small">{t("instruments.bridgeRemoved")}</span>
    );
  const quiet =
    !i.bridgeLastSeenAt ||
    Date.now() - new Date(i.bridgeLastSeenAt).getTime() > 2 * 60_000;
  if (quiet)
    return (
      <span className="muted small">
        {i.bridgeLastSeenAt
          ? t("instruments.bridgeQuiet", {
              when: formatDateTime(i.bridgeLastSeenAt),
            })
          : t("instruments.bridgeNever")}
      </span>
    );
  const state = i.connection?.state ?? "unknown";
  return (
    <>
      <StatusBadge
        status={state}
        prefix="connection"
        tones={CONNECTION_TONES}
      />
      {i.connection?.detail && (
        <span className="muted small block">{i.connection.detail}</span>
      )}
    </>
  );
}

const BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];

const blank = {
  name: "",
  bridge: "",
  driver: "hl7",
  hostQuery: false,
  kind: "tcp-server",
  host: "",
  port: "",
  path: "",
  baudRate: "9600",
  dataBits: "8",
  parity: "none",
  stopBits: "1",
  resultMode: "draft",
  qcPrefixes: "",
  active: true,
  codeMap: [],
};

function InstrumentDrawer({ instrument, onClose, onSaved }) {
  const notify = useToast();
  const [form, setForm] = useState(blank);
  const [bridges, setBridges] = useState([]);
  const [panels, setPanels] = useState([]);
  const [busy, setBusy] = useState(false);
  const isNew = !instrument?._id;

  useEffect(() => {
    if (!instrument) return;
    fetchBridges().then(
      (list) => setBridges(list.filter((b) => !b.revokedAt)),
      () => {},
    );
    fetchPanels().then(setPanels, () => {});
    setForm(
      instrument._id
        ? {
            name: instrument.name,
            bridge: String(instrument.bridge),
            driver: instrument.driver ?? "hl7",
            hostQuery: Boolean(instrument.hostQuery),
            kind: instrument.transport?.kind ?? "tcp-server",
            host: instrument.transport?.host ?? "",
            port: String(instrument.transport?.port ?? ""),
            path: instrument.transport?.path ?? "",
            baudRate: String(instrument.transport?.baudRate ?? 9600),
            dataBits: String(instrument.transport?.dataBits ?? 8),
            parity: instrument.transport?.parity ?? "none",
            stopBits: String(instrument.transport?.stopBits ?? 1),
            resultMode: instrument.resultMode,
            qcPrefixes: (instrument.qcPrefixes ?? []).join(", "),
            active: instrument.active,
            codeMap: (instrument.codeMap ?? []).map((c) => ({ ...c })),
          }
        : blank,
    );
  }, [instrument]);

  const set = (k) => (e) =>
    setForm((f) => ({
      ...f,
      [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value,
    }));
  const setRow = (i, k) => (e) =>
    setForm((f) => ({
      ...f,
      codeMap: f.codeMap.map((row, j) =>
        j === i
          ? {
              ...row,
              [k]: e.target.value,
              ...(k === "panel" ? { analyte: "" } : {}),
            }
          : row,
      ),
    }));

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    const body = {
      name: form.name.trim(),
      bridge: form.bridge,
      driver: form.driver,
      hostQuery: form.driver === "astm" && form.hostQuery,
      transport:
        form.kind === "serial"
          ? {
              kind: "serial",
              path: form.path.trim(),
              baudRate: Number(form.baudRate),
              dataBits: Number(form.dataBits),
              parity: form.parity,
              stopBits: Number(form.stopBits),
            }
          : {
              kind: form.kind,
              host: form.host.trim(),
              port: Number(form.port),
            },
      resultMode: form.resultMode,
      qcPrefixes: form.qcPrefixes
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      active: form.active,
      codeMap: form.codeMap
        .filter((r) => r.code.trim())
        .map((r) => ({
          code: r.code.trim(),
          panel: r.panel,
          analyte: r.analyte,
        })),
    };
    try {
      if (isNew) await createInstrument(body);
      else await updateInstrument(instrument._id, body);
      notify(t("instruments.saved"));
      await onSaved();
    } catch (err) {
      const issues = err?.response?.data?.issues
        ?.map((i) => `${i.path}: ${i.message}`)
        .join("; ");
      notify(issues || errorMessage(err, t("common.failed")), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open={Boolean(instrument)}
      onClose={onClose}
      title={
        isNew
          ? t("instruments.add")
          : t("instruments.editTitle", { name: instrument?.name ?? "" })
      }
      width={640}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            form="instrument-form"
            className="btn btn-primary"
            disabled={busy}
          >
            {t("common.save")}
          </button>
        </>
      }
    >
      <form id="instrument-form" className="stack" onSubmit={submit} noValidate>
        <div className="field-grid">
          <div className="field">
            <label htmlFor="i-name">{t("instruments.name")}</label>
            <input
              id="i-name"
              className="input"
              value={form.name}
              onChange={set("name")}
              maxLength={80}
              data-autofocus
              required
            />
          </div>
          <div className="field">
            <label htmlFor="i-bridge">{t("instruments.bridge")}</label>
            <select
              id="i-bridge"
              className="select"
              value={form.bridge}
              onChange={set("bridge")}
              required
            >
              <option value="">{t("common.choose")}</option>
              {bridges.map((b) => (
                <option key={b._id} value={b._id}>
                  {b.name}
                </option>
              ))}
            </select>
            {bridges.length === 0 && (
              <span className="muted small">
                <Link className="text-link" to="/admin/bridges">
                  {t("instruments.addBridgeFirst")}
                </Link>
              </span>
            )}
          </div>
        </div>

        <div className="field">
          <label htmlFor="i-driver">{t("instruments.driver")}</label>
          <select
            id="i-driver"
            className="select"
            value={form.driver}
            onChange={set("driver")}
          >
            {["hl7", "astm"].map((d) => (
              <option key={d} value={d}>
                {t(`instruments.driver.${d}`)}
              </option>
            ))}
          </select>
        </div>

        <fieldset className="field">
          <legend>{t("instruments.link")}</legend>
          <div className="segmented">
            {["tcp-server", "tcp-client", "serial"].map((k) => (
              <label
                key={k}
                className={form.kind === k ? "selected" : undefined}
              >
                <input
                  type="radio"
                  name="kind"
                  value={k}
                  checked={form.kind === k}
                  onChange={set("kind")}
                />
                {t(`instruments.kind.${k}`)}
              </label>
            ))}
          </div>
          <span className="muted small">
            {t(`instruments.kind.${form.kind}.help`)}
          </span>
        </fieldset>
        {form.kind === "serial" ? (
          <>
            <div className="field">
              <label htmlFor="i-path">{t("instruments.serialPath")}</label>
              <input
                id="i-path"
                className="input mono"
                value={form.path}
                onChange={set("path")}
                placeholder="/dev/ttyUSB0"
                maxLength={255}
                required
              />
              <span className="muted small">
                {t("instruments.serialPathHelp")}
              </span>
            </div>
            <div className="field-grid">
              <div className="field">
                <label htmlFor="i-baud">{t("instruments.baudRate")}</label>
                <select
                  id="i-baud"
                  className="select"
                  value={form.baudRate}
                  onChange={set("baudRate")}
                >
                  {BAUD_RATES.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="i-databits">{t("instruments.dataBits")}</label>
                <select
                  id="i-databits"
                  className="select"
                  value={form.dataBits}
                  onChange={set("dataBits")}
                >
                  <option value="8">8</option>
                  <option value="7">7</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="i-parity">{t("instruments.parity")}</label>
                <select
                  id="i-parity"
                  className="select"
                  value={form.parity}
                  onChange={set("parity")}
                >
                  {["none", "even", "odd"].map((p) => (
                    <option key={p} value={p}>
                      {t(`instruments.parity.${p}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="i-stopbits">{t("instruments.stopBits")}</label>
                <select
                  id="i-stopbits"
                  className="select"
                  value={form.stopBits}
                  onChange={set("stopBits")}
                >
                  <option value="1">1</option>
                  <option value="2">2</option>
                </select>
              </div>
            </div>
          </>
        ) : (
          <div className="field-grid">
            <div className="field">
              <label htmlFor="i-host">
                {t(
                  form.kind === "tcp-client"
                    ? "instruments.host"
                    : "instruments.listenHost",
                )}
              </label>
              <input
                id="i-host"
                className="input mono"
                value={form.host}
                onChange={set("host")}
                placeholder={
                  form.kind === "tcp-client"
                    ? "192.168.1.50"
                    : t("instruments.allAddresses")
                }
              />
            </div>
            <div className="field">
              <label htmlFor="i-port">{t("instruments.port")}</label>
              <input
                id="i-port"
                className="input mono"
                type="number"
                min="1"
                max="65535"
                value={form.port}
                onChange={set("port")}
                required
              />
            </div>
          </div>
        )}

        {form.driver === "astm" && (
          <label className="check-line">
            <input
              type="checkbox"
              checked={form.hostQuery}
              onChange={set("hostQuery")}
            />
            <span>
              <strong>{t("instruments.hostQuery")}</strong>
              <span className="muted small block">
                {t("instruments.hostQueryHelp")}
              </span>
            </span>
          </label>
        )}

        <fieldset className="field">
          <legend>{t("instruments.results")}</legend>
          {["draft", "review"].map((m) => (
            <label key={m} className="check-line">
              <input
                type="radio"
                name="resultMode"
                value={m}
                checked={form.resultMode === m}
                onChange={set("resultMode")}
              />
              <span>
                <strong>{t(`instruments.mode.${m}`)}</strong>
                <span className="muted small block">
                  {t(`instruments.mode.${m}.help`)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>

        <div className="field">
          <label htmlFor="i-qc">{t("instruments.qcPrefixes")}</label>
          <input
            id="i-qc"
            className="input mono"
            value={form.qcPrefixes}
            onChange={set("qcPrefixes")}
            placeholder="QC, CTRL"
          />
          <span className="muted small">{t("instruments.qcHelp")}</span>
        </div>

        <section className="stack-sm" aria-labelledby="code-map-title">
          <h3 id="code-map-title" className="section-title">
            {t("instruments.codeMap")}
          </h3>
          <p className="muted small">{t("instruments.codeMapHelp")}</p>
          {form.codeMap.length > 0 && (
            <table className="table code-map table-cards">
              <thead>
                <tr>
                  <th scope="col">{t("instruments.code")}</th>
                  <th scope="col">{t("instruments.test")}</th>
                  <th scope="col">{t("instruments.result")}</th>
                  <th scope="col">
                    <span className="visually-hidden">
                      {t("common.actions")}
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {form.codeMap.map((row, i) => {
                  const panel = panels.find((p) => p.code === row.panel);
                  return (
                    <tr key={i}>
                      <td data-label={t("instruments.code")}>
                        <input
                          className="input mono"
                          value={row.code}
                          onChange={setRow(i, "code")}
                          aria-label={t("instruments.code")}
                          maxLength={80}
                        />
                      </td>
                      <td data-label={t("instruments.test")}>
                        <select
                          className="select"
                          value={row.panel}
                          onChange={setRow(i, "panel")}
                          aria-label={t("instruments.test")}
                        >
                          <option value="">{t("common.choose")}</option>
                          {panels.map((p) => (
                            <option key={p.code} value={p.code}>
                              {p.code} · {p.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td data-label={t("instruments.result")}>
                        <select
                          className="select"
                          value={row.analyte}
                          onChange={setRow(i, "analyte")}
                          aria-label={t("instruments.result")}
                        >
                          <option value="">{t("instruments.wholeTest")}</option>
                          {(panel?.analytes ?? []).map((a) => (
                            <option key={a.key} value={a.key}>
                              {a.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() =>
                            setForm((f) => ({
                              ...f,
                              codeMap: f.codeMap.filter((_, j) => j !== i),
                            }))
                          }
                          aria-label={t("instruments.removeCode", {
                            code: row.code || "—",
                          })}
                        >
                          {t("common.remove")}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                setForm((f) => ({
                  ...f,
                  codeMap: [...f.codeMap, { code: "", panel: "", analyte: "" }],
                }))
              }
            >
              {t("instruments.addCode")}
            </button>
          </div>
        </section>

        <label className="check-line">
          <input
            type="checkbox"
            checked={form.active}
            onChange={set("active")}
          />
          <span>
            <strong>{t("instruments.active")}</strong>
            <span className="muted small block">
              {t("instruments.activeHelp")}
            </span>
          </span>
        </label>
      </form>
    </Drawer>
  );
}
