import { useCallback, useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { t } from "../i18n";
import {
  errorMessage,
  fetchInstruments,
  fetchMessage,
  fetchMessageRaw,
  fetchMessages,
} from "../lib/api";
import { authClient } from "../lib/auth";
import { formatDateTime } from "../lib/lis";
import StatusBadge, { MESSAGE_TONES } from "../components/StatusBadge";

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
// and HL7 result files. One message: /messages/:id.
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
    instrument: params.get("instrument") ?? "",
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
          value={filters.status}
          onChange={(e) => setFilter("status", e.target.value)}
          aria-label={t("messages.status")}
        >
          <option value="">{t("messages.allStatuses")}</option>
          {STATUSES.map((s) => (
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
                      {m.channel === "file"
                        ? t("messages.file")
                        : m.instrumentName || "—"}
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
                        prefix="messageStatus"
                        tones={MESSAGE_TONES}
                      />
                      {m.counts && (
                        <span className="counts-line block">
                          {countsText(m.counts)}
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

function MessageDetail({ id }) {
  const { data: session } = authClient.useSession();
  const isAdmin = session?.user.role === "admin";
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [raw, setRaw] = useState({ state: "hidden" });
  useEffect(() => {
    fetchMessage(id).then(setData, () => setError(true));
  }, [id]);

  if (error)
    return <p className="banner banner-error">{t("messages.notFound")}</p>;
  if (!data) return <p className="muted">{t("common.loading")}</p>;
  const { message: m, summary, unmatched } = data;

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
            {m.channel === "file"
              ? t("messages.fileMessage")
              : t("messages.fromInstrument", { name: m.instrumentName || "—" })}
          </h1>
          <p className="page-lede">{formatDateTime(m.createdAt)}</p>
        </div>
        <StatusBadge
          status={m.status}
          prefix="messageStatus"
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
              <dt>{t("messages.results")}</dt>
              <dd>{countsText(m.counts)}</dd>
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
