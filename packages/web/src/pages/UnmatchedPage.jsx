import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { t } from "../i18n";
import {
  assignUnmatched,
  discardUnmatched,
  errorMessage,
  fetchUnmatched,
  reprocessUnmatched,
} from "../lib/api";
import { formatDateTime } from "../lib/lis";
import Drawer from "../components/Drawer";
import ReasonDrawer from "../components/ReasonDrawer";
import { useToast } from "../components/Toast";

const TABS = ["open", "resolved", "discarded"];

// Analyzer results that couldn't go to an order. The analyzer was already
// answered, so they wait here: try again once the cause is fixed, send them
// to an order by hand, or discard them.
export default function UnmatchedPage() {
  const notify = useToast();
  const [tab, setTab] = useState("open");
  const [items, setItems] = useState(null);
  const [error, setError] = useState(false);
  const [assigning, setAssigning] = useState(null);
  const [discarding, setDiscarding] = useState(null);
  const [busy, setBusy] = useState(null);

  const load = useCallback(
    () => fetchUnmatched(tab).then(setItems, () => setError(true)),
    [tab],
  );
  useEffect(() => {
    setItems(null);
    load();
  }, [load]);
  const changed = () => {
    load();
    window.dispatchEvent(new Event("scopex:unmatched"));
  };

  const reprocess = async (u) => {
    setBusy(u._id);
    try {
      const res = await reprocessUnmatched(u._id);
      if (res.matched)
        notify(t("unmatched.matched", { accession: res.accession }));
      else
        notify(t("unmatched.stillUnmatched", { reason: res.message }), "error");
      changed();
    } catch (err) {
      notify(errorMessage(err, t("common.failed")), "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <nav className="crumbs" aria-label={t("common.breadcrumb")}>
            <Link to="/instruments">{t("nav.instruments")}</Link>
          </nav>
          <h1>{t("unmatched.title")}</h1>
          <p className="page-lede">{t("unmatched.lede")}</p>
        </div>
      </div>

      <div className="toolbar">
        <div
          className="segmented"
          role="radiogroup"
          aria-label={t("unmatched.show")}
        >
          {TABS.map((s) => (
            <label key={s} className={tab === s ? "selected" : undefined}>
              <input
                type="radio"
                name="unmatched-tab"
                value={s}
                checked={tab === s}
                onChange={() => setTab(s)}
              />
              {t(`unmatched.status.${s}`)}
            </label>
          ))}
        </div>
      </div>

      {error && <p className="banner banner-error">{t("common.failed")}</p>}
      {!items && !error && <p className="muted">{t("common.loading")}</p>}
      {items?.length === 0 && (
        <p className="empty">
          {t(tab === "open" ? "unmatched.noneOpen" : "unmatched.none")}
        </p>
      )}
      {items?.length > 0 && (
        <section className="card table-card">
          <div className="table-scroll">
            <table className="table table-cards">
              <thead>
                <tr>
                  <th scope="col">{t("messages.when")}</th>
                  <th scope="col">{t("messages.from")}</th>
                  <th scope="col">{t("unmatched.sample")}</th>
                  <th scope="col">{t("messages.results")}</th>
                  <th scope="col">
                    {t(tab === "open" ? "unmatched.why" : "unmatched.outcome")}
                  </th>
                  {tab === "open" && (
                    <th scope="col">
                      <span className="visually-hidden">
                        {t("common.actions")}
                      </span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {items.map((u) => (
                  <tr key={u._id}>
                    <td data-label={t("messages.when")} className="nowrap">
                      <Link className="text-link" to={`/messages/${u.message}`}>
                        {formatDateTime(u.createdAt)}
                      </Link>
                    </td>
                    <td data-label={t("messages.from")}>
                      {u.instrumentName || "—"}
                    </td>
                    <td
                      data-label={t("unmatched.sample")}
                      className="mono small"
                    >
                      {u.specimenId || "—"}
                    </td>
                    <td data-label={t("messages.results")} className="small">
                      {u.results.length > 4
                        ? t("unmatched.resultCount", {
                            count: u.results.length,
                          })
                        : u.results
                            .map(
                              (r) =>
                                `${r.code} ${r.value}${r.unit ? ` ${r.unit}` : ""}`,
                            )
                            .join(" · ")}
                    </td>
                    <td
                      data-label={
                        tab === "open"
                          ? t("unmatched.why")
                          : t("unmatched.outcome")
                      }
                      className="small"
                    >
                      {tab === "open" ? u.reason : <Outcome u={u} />}
                    </td>
                    {tab === "open" && (
                      <td>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => reprocess(u)}
                            disabled={busy === u._id}
                          >
                            {t("unmatched.reprocess")}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setAssigning(u)}
                          >
                            {t("unmatched.assign")}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm btn-danger-text"
                            onClick={() => setDiscarding(u)}
                          >
                            {t("unmatched.discard")}
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <AssignDrawer
        item={assigning}
        onClose={() => setAssigning(null)}
        onDone={(accession) => {
          setAssigning(null);
          notify(t("unmatched.matched", { accession }));
          changed();
        }}
      />
      <ReasonDrawer
        request={discarding}
        onClose={() => setDiscarding(null)}
        title={t("unmatched.discardTitle")}
        subtitle={
          discarding
            ? `${discarding.instrumentName} · ${discarding.specimenId || "—"}`
            : ""
        }
        action={t("unmatched.discard")}
        maxLength={300}
        onSubmit={async (reason) => {
          try {
            await discardUnmatched(discarding._id, reason);
            setDiscarding(null);
            notify(t("unmatched.discarded"));
            changed();
          } catch (err) {
            notify(errorMessage(err, t("common.failed")), "error");
          }
        }}
      />
    </>
  );
}

function Outcome({ u }) {
  const by = u.resolvedBy?.name ?? "";
  if (u.status === "discarded")
    return t("unmatched.discardedBy", {
      by,
      when: formatDateTime(u.resolvedAt),
    });
  return (
    <>
      {t("unmatched.resolvedBy", { by, when: formatDateTime(u.resolvedAt) })}{" "}
      {u.accession && (
        <Link className="text-link" to={`/orders/${u.accession}`}>
          {u.accession}
        </Link>
      )}
    </>
  );
}

function AssignDrawer({ item, onClose, onDone }) {
  const notify = useToast();
  const [accession, setAccession] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setAccession(""), [item]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await assignUnmatched(item._id, accession.trim());
      onDone(res.accession);
    } catch (err) {
      const issue = err?.response?.data?.issues?.[0]?.message;
      notify(issue || errorMessage(err, t("common.failed")), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open={Boolean(item)}
      onClose={onClose}
      title={t("unmatched.assignTitle")}
      subtitle={
        item ? `${item.instrumentName} · ${item.specimenId || "—"}` : ""
      }
      width={460}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("common.back")}
          </button>
          <button
            type="submit"
            form="assign-form"
            className="btn btn-primary"
            disabled={busy || !accession.trim()}
          >
            {t("unmatched.assign")}
          </button>
        </>
      }
    >
      <form id="assign-form" className="stack" onSubmit={submit}>
        <div className="field">
          <label htmlFor="assign-accession">{t("order.accession")}</label>
          <input
            id="assign-accession"
            className="input mono"
            value={accession}
            onChange={(e) => setAccession(e.target.value)}
            placeholder="261211-0001"
            data-autofocus
          />
        </div>
        <p className="muted small">{t("unmatched.assignHelp")}</p>
      </form>
    </Drawer>
  );
}
