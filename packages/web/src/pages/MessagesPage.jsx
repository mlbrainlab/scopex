import { useCallback, useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { t } from "../i18n";
import {
  errorMessage,
  fetchInstruments,
  fetchMessage,
  fetchMessageRaw,
  fetchMessages,
  reprocessMessage,
  setAsideMessage,
} from "../lib/api";
import { useToast } from "../components/Toast";
import { authClient } from "../lib/auth";
import { formatDateTime } from "../lib/lis";
import StatusBadge, { MESSAGE_TONES } from "../components/StatusBadge";

const CHANNELS = ["instrument", "file", "mllp"];
const OUT_STATUSES = ["queued", "acknowledged", "rejected", "failed", "superseded"];

const STATUSES = [
  "matched",
  "partial",
  "unmatched",
  "resolved",
  "qc",
  "duplicate",
  "error",
  "imported",
];

// The message log: what each analyzer sent and what Scopex did with it,
// HL7 result files, orders from EMR interfaces, and (direction out) the
// results Scopex sent EMRs. One message:
// /messages/:id.
export default function MessagesPage() {
  const { id } = useParams();
  return id ? <MessageDetail id={id} /> : <MessageList />;
}

function MessageList() {
  const [params, setParams] = useSearchParams();
  const [instruments, setInstruments] = useState([]);
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState(params.get("q") ?? "");
  const filters = {
    direction: params.get("direction") ?? "",
    instrument: params.get("instrument") ?? "",
    channel: params.get("channel") ?? "",
    endpoint: params.get("endpoint") ?? "",
    open: params.get("open") ?? "",
    status: params.get("status") ?? "",
    day: params.get("day") ?? "",
    q: params.get("q") ?? "",
  };
  const key = JSON.stringify(filters);

  useEffect(() => {
    fetchInstruments().then(setInstruments, () => {});
  }, []);

  const load = useCallback(
    async (before) => {
      const f = JSON.parse(key);
      const p = Object.fromEntries(
        Object.entries({ ...f, before }).filter(([, v]) => v),
      );
      try {
        const res = await fetchMessages(p);
        setData((d) =>
          before && d
            ? { messages: [...d.messages, ...res.messages], more: res.more }
            : res,
        );
        setError(false);
      } catch {
        setError(true);
      }
    },
    [key],
  );
  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  const setFilter = (k, v) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    // Sent and received messages have different statuses.
    if (k === "direction") next.delete("status");
    setParams(next, { replace: true });
  };

  return (
    <>
      <div className="page-header">
        <div>
          <nav className="crumbs" aria-label={t("common.breadcrumb")}>
            <Link to="/instruments">{t("nav.instruments")}</Link>
          </nav>
          <h1>{t("messages.title")}</h1>
          <p className="page-lede">{t("messages.lede")}</p>
        </div>
      </div>

      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          setFilter("q", query.trim());
        }}
      >
        <label className="search">
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
            <circle
              cx="11"
              cy="11"
              r="7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            />
            <path
              d="M20 20l-3.5-3.5"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onBlur={() => setFilter("q", query.trim())}
            placeholder={t("messages.searchPlaceholder")}
            aria-label={t("messages.search")}
          />
        </label>
        <select
          className="select"
          value={filters.instrument}
          onChange={(e) => setFilter("instrument", e.target.value)}
          aria-label={t("messages.instrument")}
        >
          <option value="">{t("messages.allInstruments")}</option>
          {instruments.map((i) => (
            <option key={i._id} value={i._id}>
              {i.name}
            </option>
          ))}
        </select>
        <select
          className="select"
          value={filters.direction}
          onChange={(e) => setFilter("direction", e.target.value)}
          aria-label={t("messages.direction")}
        >
          <option value="">{t("messages.direction.in")}</option>
          <option value="out">{t("messages.direction.out")}</option>
        </select>
        <select
          className="select"
          value={filters.channel}
          onChange={(e) => setFilter("channel", e.target.value)}
          aria-label={t("messages.channel")}
        >
          <option value="">{t("messages.allChannels")}</option>
          {CHANNELS.map((c) => (
            <option key={c} value={c}>
              {t(`messages.channel.${c}`)}
            </option>
          ))}
        </select>
        <select
          className="select"
          value={filters.status}
          onChange={(e) => setFilter("status", e.target.value)}
          aria-label={t("messages.status")}
        >
          <option value="">{t("messages.allStatuses")}</option>
          {(filters.direction === "out" ? OUT_STATUSES : STATUSES).map((s) => (
            <option key={s} value={s}>
              {t(`messageStatus.${s}`)}
            </option>
          ))}
        </select>
        <input
          type="date"
          className="input input-date"
          value={filters.day}
          onChange={(e) => setFilter("day", e.target.value)}
          aria-label={t("messages.day")}
        />
      </form>

      {error && <p className="banner banner-error">{t("common.failed")}</p>}
      {!data && !error && <p className="muted">{t("common.loading")}</p>}
      {data?.messages.length === 0 && (
        <p className="empty">{t("messages.none")}</p>
      )}
      {data?.messages.length > 0 && (
        <section className="card table-card">
          <div className="table-scroll">
            <table className="table table-cards">
              <thead>
                <tr>
                  <th scope="col">{t("messages.when")}</th>
                  <th scope="col">{t("messages.from")}</th>
                  <th scope="col">{t("messages.samples")}</th>
                  <th scope="col">{t("order.accession")}</th>
                  <th scope="col">{t("messages.status")}</th>
                </tr>
              </thead>
              <tbody>
                {data.messages.map((m) => (
                  <tr key={m._id}>
                    <td data-label={t("messages.when")} className="nowrap">
                      <Link className="text-link" to={`/messages/${m._id}`}>
                        {formatDateTime(m.createdAt)}
                      </Link>
                    </td>
                    <td data-label={t("messages.from")}>
                      {m.direction === "out"
                        ? m.endpointName || "—"
                        : m.channel === "file"
                          ? t("messages.file")
                          : m.endpointName || m.instrumentName || "—"}
                    </td>
                    <td
                      data-label={t("messages.samples")}
                      className="mono small"
                    >
                      {(m.specimenIds ?? []).join(", ")}
                    </td>
                    <td data-label={t("order.accession")} className="small">
                      {(m.accessions ?? []).map((a, i) => (
                        <span key={a}>
                          {i > 0 && ", "}
                          <Link className="text-link" to={`/orders/${a}`}>
                            {a}
                          </Link>
                        </span>
                      ))}
                    </td>
                    <td data-label={t("messages.status")}>
                      <StatusBadge
                        status={m.status}
                        prefix={m.endpoint && m.direction !== "out" ? "emrStatus" : "messageStatus"}
                        tones={MESSAGE_TONES}
                      />
                      {m.counts && (
                        <span className="counts-line block">
                          {m.endpoint
                            ? placedText(m.counts)
                            : countsText(m.counts)}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {data?.more && (
        <div className="form-actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => load(data.messages.at(-1)._id)}
          >
            {t("messages.more")}
          </button>
        </div>
      )}
    </>
  );
}

// "3 of 8 matched · 5 unmatched", leaving out parts that are zero.
function countsText(c) {
  if (c.qc && c.qc === c.results)
    return t("messages.countsQc", { count: c.qc });
  return [
    c.results > c.qc &&
      t("messages.countsMatched", {
        matched: c.matched,
        results: c.results - c.qc,
      }),
    c.unmatched > 0 && t("messages.countsUnmatched", { count: c.unmatched }),
    c.qc > 0 && t("messages.countsQc", { count: c.qc }),
  ]
    .filter(Boolean)
    .join(" · ");
}

// EMR orders: how many of the message's tests were placed (or cancelled).
const placedText = (c) =>
  t("messages.countsPlaced", { done: c.matched, total: c.results });

function MessageDetail({ id }) {
  const { data: session } = authClient.useSession();
  const isAdmin = session?.user.role === "admin";
  const notify = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [raw, setRaw] = useState({ state: "hidden" });
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const reload = useCallback(
    () => fetchMessage(id).then(setData, () => setError(true)),
    [id],
  );
  useEffect(() => {
    reload();
  }, [reload]);

  if (error)
    return <p className="banner banner-error">{t("messages.notFound")}</p>;
  if (!data) return <p className="muted">{t("common.loading")}</p>;
  const { message: m, summary, tests, unmatched } = data;
  const sent = m.direction === "out";
  const fromEmr = Boolean(m.endpoint) && !sent;
  const waiting = fromEmr && (m.status === "error" || m.status === "partial");

  const act = async (fn, done) => {
    setBusy(true);
    try {
      const res = await fn();
      notify(res?.problem ? res.problem.reason : done, res?.problem ? "error" : undefined);
      window.dispatchEvent(new Event("scopex:unmatched"));
      setNote("");
      await reload();
    } catch (err) {
      notify(errorMessage(err, t("common.failed")), "error");
    } finally {
      setBusy(false);
    }
  };

  const showRaw = async () => {
    setRaw({ state: "loading" });
    try {
      setRaw({ state: "shown", text: await fetchMessageRaw(id) });
    } catch (err) {
      setRaw({ state: "error", text: errorMessage(err, t("common.failed")) });
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <nav className="crumbs" aria-label={t("common.breadcrumb")}>
            <Link to="/instruments">{t("nav.instruments")}</Link> /{" "}
            <Link to="/messages">{t("messages.title")}</Link>
          </nav>
          <h1>
            {sent
              ? t("messages.sentTo", { name: m.endpointName || "—" })
              : m.channel === "file"
              ? t("messages.fileMessage")
              : fromEmr
                ? t("messages.fromEmr", { name: m.endpointName || "—" })
                : t("messages.fromInstrument", { name: m.instrumentName || "—" })}
          </h1>
          <p className="page-lede">{formatDateTime(m.createdAt)}</p>
        </div>
        <StatusBadge
          status={m.status}
          prefix={fromEmr ? "emrStatus" : "messageStatus"}
          tones={MESSAGE_TONES}
        />
      </div>

      {m.reason && (
        <div
          className={`banner ${m.status === "error" || m.status === "unmatched" ? "banner-error" : "banner-neutral"}`}
          role="status"
        >
          {m.reason}
        </div>
      )}

      <section className="card card-pad">
        <dl className="meta-grid">
          <div>
            <dt>{t("messages.type")}</dt>
            <dd className="mono">{m.type || "—"}</dd>
          </div>
          {m.protocol !== "astm" && (
            <div>
              <dt>{t("messages.controlId")}</dt>
              <dd className="mono">{m.controlId || "—"}</dd>
            </div>
          )}
          <div>
            <dt>{t("messages.sender")}</dt>
            <dd className="mono">{m.sender || "—"}</dd>
          </div>
          {m.receivedAt && (
            <div>
              <dt>{t("messages.receivedByBridge")}</dt>
              <dd>{formatDateTime(m.receivedAt)}</dd>
            </div>
          )}
          {m.counts && (
            <div>
              <dt>{t(fromEmr ? "messages.tests" : "messages.results")}</dt>
              <dd>{fromEmr ? placedText(m.counts) : countsText(m.counts)}</dd>
            </div>
          )}
          {m.duplicateOf && (
            <div>
              <dt>{t("messages.repeatOf")}</dt>
              <dd>
                <Link className="text-link" to={`/messages/${m.duplicateOf}`}>
                  {t("messages.firstCopy")}
                </Link>
              </dd>
            </div>
          )}
        </dl>
      </section>

      {m.status === "resolved" && m.resolvedBy && (
        <p className="muted small">
          {t("messages.setAsideBy", {
            by: m.resolvedBy.name,
            when: formatDateTime(m.resolvedAt),
            note: m.note ?? "",
          })}
        </p>
      )}

      {tests?.length > 0 && (
        <section className="card table-card" aria-label={t("messages.tests")}>
          <div className="card-head">
            <h2 className="card-title">{t("messages.tests")}</h2>
          </div>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t("messages.control")}</th>
                  <th scope="col">{t("messages.placer")}</th>
                  <th scope="col">{t("messages.emrCode")}</th>
                </tr>
              </thead>
              <tbody>
                {tests.map((x, i) => (
                  <tr key={i}>
                    <td className="small">
                      {["NW", "CA", "OC", "DC"].includes(x.control)
                        ? t(`messages.control.${x.control}`)
                        : x.control}
                      {x.urgent && (
                        <>
                          {" "}
                          <span className="urgent">{t("messages.urgent")}</span>
                        </>
                      )}
                    </td>
                    <td className="mono small">{x.placer || "—"}</td>
                    <td className="mono small">{x.code || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {isAdmin && waiting && (
        <section className="card card-pad stack-sm">
          <div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() =>
                act(() => reprocessMessage(m._id), t("messages.reprocessed"))
              }
            >
              {t("messages.reprocess")}
            </button>
          </div>
          <form
            className="row-actions"
            onSubmit={(e) => {
              e.preventDefault();
              if (note.trim())
                act(
                  () => setAsideMessage(m._id, note.trim()),
                  t("messages.setAsideDone"),
                );
            }}
          >
            <input
              className="input"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={300}
              placeholder={t("messages.setAsideNote")}
              aria-label={t("messages.setAsideNote")}
            />
            <button
              type="submit"
              className="btn btn-ghost btn-sm"
              disabled={busy || !note.trim()}
            >
              {t("messages.setAside")}
            </button>
          </form>
        </section>
      )}

      {summary?.parts.map((part, i) => (
        <section
          key={i}
          className="card table-card"
          aria-label={t("messages.part", { n: i + 1 })}
        >
          <div className="card-head">
            <h2 className="card-title">
              {part.test || t("messages.noTest")} ·{" "}
              <span className="mono">{part.specimenIds.join(", ") || "—"}</span>
            </h2>
          </div>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t("instruments.code")}</th>
                  <th scope="col">{t("messages.name")}</th>
                  <th scope="col">{t("messages.value")}</th>
                  <th scope="col">{t("messages.unit")}</th>
                  <th scope="col">{t("messages.resultStatus")}</th>
                </tr>
              </thead>
              <tbody>
                {part.results.map((r, j) => (
                  <tr key={j}>
                    <td className="mono small">{r.code}</td>
                    <td>{r.name}</td>
                    <td className="mono">{r.value}</td>
                    <td className="small">{r.unit}</td>
                    <td className="mono small">{r.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}

      {unmatched.length > 0 && (
        <section className="card card-pad stack-sm">
          <h2 className="card-title">{t("nav.unmatched")}</h2>
          <ul className="plain-list">
            {unmatched.map((u) => (
              <li key={u._id}>
                <span className="mono">{u.specimenId || "—"}</span> ·{" "}
                {t(`unmatched.status.${u.status}`)}
                {u.status === "open"
                  ? ` · ${u.reason}`
                  : u.accession
                    ? ` · ${u.accession}`
                    : ""}
              </li>
            ))}
          </ul>
          <div>
            <Link className="text-link" to="/unmatched">
              {t("messages.toUnmatched")}
            </Link>
          </div>
        </section>
      )}

      {isAdmin && (
        <section className="card card-pad stack-sm">
          <h2 className="card-title">{t("messages.raw")}</h2>
          <p className="muted small">{t("messages.rawHelp")}</p>
          {raw.state === "shown" ? (
            <pre className="raw-text">{raw.text.replace(/\r/g, "\n")}</pre>
          ) : (
            <div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={showRaw}
                disabled={raw.state === "loading"}
              >
                {t("messages.showRaw")}
              </button>
              {raw.state === "error" && (
                <span className="small"> {raw.text}</span>
              )}
            </div>
          )}
        </section>
      )}
    </>
  );
}
