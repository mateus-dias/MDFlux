import { useEffect, useRef, useState } from "react";
import { Sparkles, X } from "lucide-react";
import { contactNumber } from "./commercial.mjs";
import { endpoint, rpc } from "./api";
import { money, summarize } from "./domain.mjs";
import { interpretFinance, normalize } from "./intelligence.mjs";
import { labels, modules, type Kind, type Org, type Row } from "./model";
import { answer, buildRows, chatFields, newDraft, showValue, type ChatDraft } from "./chat-records";

type Entry = {
  kind: string;
  name: string;
  amount?: number;
  due_date?: string;
  installment?: number;
  import_row?: boolean;
};
type Message = { role: "Você" | "Assistente"; text: string };

type Action = "create" | "view" | "edit" | "archive";
const actionLabels: Record<Action, string> = { create: "Cadastrar", view: "Consultar", edit: "Editar", archive: "Arquivar" };
const kinds = Object.keys(modules) as Kind[];
const RECORDS_PER_PAGE = 10;

export function Intelligence({
  org,
  reload,
  page,
  records,
  demo = false,
  embedded = false,
  saveRecords,
  archiveRecord,
  firstName,
  canOpenRecordForm,
}: {
  org: Org;
  reload: () => Promise<void>;
  page: string;
  records: Row[];
  demo?: boolean;
  embedded?: boolean;
  saveRecords: (operation: string, records: Partial<Row>[]) => Promise<void>;
  archiveRecord: (record: Row) => Promise<void>;
  firstName: string;
  canOpenRecordForm: (kind: Kind) => boolean;
}) {
  const lastQuery = useRef<{ intent: string; period: string } | undefined>(
    undefined,
  );
  const historyRef = useRef<HTMLDivElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const open = embedded || drawerOpen;
  const [action, setAction] = useState<Action>();
  const [kind, setKind] = useState<Kind>();
  const [activeRecord, setActiveRecord] = useState<Row>();
  const [search, setSearch] = useState("");
  const [resultPage, setResultPage] = useState(0);
  const [fieldValue, setFieldValue] = useState("");
  const [fieldError, setFieldError] = useState("");
  const [request, setRequest] = useState("");
  const [requestFeedback, setRequestFeedback] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState<ChatDraft>();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ id: string; rows: Entry[] }>();
  const [report, setReport] = useState<any>();
  const [collections, setCollections] = useState<
    {
      id: string;
      name: string;
      phone: string;
      client: string;
      due_date: string;
      balance: number;
    }[]
  >([]);
  const [inbox, setInbox] = useState<{
    enabled: boolean;
    days_before: number;
    items: { name: string; due_date: string; read_at: string | null }[];
  }>();
  const [rule, setRule] = useState<{ days: number; enabled: boolean }>();
  const advanced = !demo && org.subscription.plan !== "essencial";
  const add = (role: Message["role"], content: string) =>
    setMessages((old) => [...old.slice(-49), { role, text: content }]);

  const financeRole = ["owner", "manager", "finance", "viewer"].includes(
    org.role,
  );
  useEffect(() => {
    if (!open || !advanced || !financeRole) return;
    let live = true;
    rpc("intelligence_inbox", { p_org: org.id })
      .then((data) => {
        if (live) setInbox(data);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [open, advanced, financeRole, org.id]);

  useEffect(() => {
    const history = historyRef.current;
    if (open && history) history.scrollTop = history.scrollHeight;
  }, [open, messages, busy, preview, rule, draft, action, kind, activeRecord]);

  const canArchive = ["owner", "manager"].includes(org.role);
  const writable = kinds.filter(canOpenRecordForm);
  const actionKinds = action === "view" ? kinds : writable;
  const active = activeRecord && records.find((record) => record.id === activeRecord.id && !record.archived);
  const viewed = active && action === "view" ? newDraft(active.kind, active) : undefined;
  const results = kind ? records.filter((record) =>
    !record.archived && record.kind === kind && normalize(record.name).includes(normalize(search.trim())),
  ).sort((left, right) => left.name.localeCompare(right.name, "pt-BR")) : [];
  const fields = draft ? chatFields(draft, records, org) : [];
  const fieldIndex = !draft || draft.pickingField ? -1 : draft.editing
    ? fields.findIndex((field) => field.key === draft.editing)
    : fields.findIndex((field) => draft.values[field.key] === undefined && (!draft.row || field.key.startsWith("item_")));
  const field = fields[fieldIndex];

  function openDraft(next: ChatDraft) {
    setDraft(next);
    setFieldError("");
    setFieldValue(next.editing ? next.values[next.editing] || "" : "");
  }

  function resetAction() {
    setAction(undefined);
    setKind(undefined);
    setActiveRecord(undefined);
    setDraft(undefined);
    setSearch("");
    setResultPage(0);
    setFieldError("");
    setFieldValue("");
  }

  function applyAnswer(input: string, skip = false) {
    if (!draft || !field || busy) return;
    try {
      if (!skip && !input.trim()) throw new Error("Preencha este campo para continuar.");
      const value = skip ? "" : field.choices
        ? input
        : answer(field, field.type === "datetime" ? input.replace("T", " ") : input, draft);
      const values = { ...draft.values, [field.key]: value };
      if (field.key === "mode" && values.mode !== draft.values.mode) delete values.count;
      openDraft({ ...draft, values, editing: undefined, pickingField: false });
    } catch (error) {
      setFieldError(error instanceof Error ? error.message : "Confira o valor informado.");
    }
  }

  async function confirmRecord() {
    if (busy || !draft || field || draft.pickingField) return;
    setBusy(true);
    setFieldError("");
    try {
      const entries = buildRows(draft, org, true);
      await saveRecords(draft.operation, entries);
      resetAction();
      add("Assistente", draft.row ? "Alteração salva." : entries.length > 1 ? entries.length + " parcelas mensais salvas." : "Registro salvo.");
    } catch (error) {
      setFieldError(error instanceof Error ? error.message : "Não foi possível salvar o registro.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmArchive() {
    if (!canArchive || !activeRecord || !active || busy) return;
    setBusy(true);
    setFieldError("");
    try {
      await archiveRecord(activeRecord);
      resetAction();
      add("Assistente", "Registro arquivado. O histórico foi mantido.");
    } catch (error) {
      setFieldError(error instanceof Error ? error.message : "Não foi possível arquivar o registro.");
    } finally {
      setBusy(false);
    }
  }

  async function askForAction() {
    const message = request.trim();
    if (!message || busy || action) return;
    setRequestFeedback("");
    setBusy(true);
    try {
      if (/\b(nao|nunca)\b/.test(normalize(message))) {
        setRequestFeedback("Escolha nos botões a ação que deseja realizar.");
        return;
      }
      const suggestion = await endpoint("intelligence-cloud", { org: org.id, message });
      if (suggestion.action === "finance") {
        const shortcuts: Record<string, string> = {
          receivables: "Quanto tenho para receber?", payables: "Quanto tenho para pagar?",
          overdue: "Quais contas estão vencidas?", cash: "Analise meu caixa", collections: "Preparar cobranças",
        };
        if (!financeRole || !Object.hasOwn(shortcuts, suggestion.kind)) throw new Error("Consulta financeira indisponível para seu perfil.");
        setRequest("");
        await run(shortcuts[suggestion.kind]);
        return;
      }
      if (!Object.hasOwn(actionLabels, suggestion.action) || !Object.hasOwn(modules, suggestion.kind)) {
        setRequestFeedback("Não consegui identificar a ação. Selecione uma opção acima.");
        return;
      }
      const nextAction = suggestion.action as Action;
      const nextKind = suggestion.kind as Kind;
      if ((nextAction !== "view" && !canOpenRecordForm(nextKind)) || (nextAction === "archive" && !canArchive)) {
        throw new Error("Esta ação exige permissão no seu perfil.");
      }
      resetAction();
      setRequest("");
      setAction(nextAction);
      setKind(nextKind);
      if (nextAction === "create") openDraft(newDraft(nextKind));
    } catch (error) {
      const detail = error instanceof Error ? error.message : "";
      setRequestFeedback(detail.includes("permissão") || detail.includes("perfil") ? detail : "IA indisponível agora. Escolha a ação nos botões.");
    } finally {
      setBusy(false);
    }
  }

  async function run(value: string) {
    if (busy || preview || rule || action || !financeRole) return;
    setBusy(true);
    setCollections([]);
    try {
      const command = normalize(value);
      if (demo) {
        const query = interpretFinance(value, lastQuery.current);
        const summary = summarize(records);
        if (query && !query.unsupported && ["default", undefined].includes(query.period)) {
          const answers: Record<string, string> = {
            balances: "Em aberto: " + money(summary.receivable) + " a receber e " + money(summary.payable) + " a pagar.",
            receivables: "Você tem " + money(summary.receivable) + " a receber.",
            payables: "Você tem " + money(summary.payable) + " a pagar.",
          };
          if (answers[query.intent]) {
            lastQuery.current = { intent: query.intent, period: "default" };
            add("Assistente", "Dados fictícios. " + answers[query.intent]);
            return;
          }
        }
        add("Assistente", "Na demonstração, pergunte quanto há para receber ou pagar. Use as ações da tela inicial para registrar uma movimentação fictícia.");
        return;
      }
      if (/prepar.*cobranca/.test(command)) {
        if (!advanced)
          throw new Error(
            "Cobranças pelo chat exigem o plano Profissional ou Empresarial.",
          );
        const items = await rpc("intelligence_collections", { p_org: org.id });
        setCollections(items);
        add(
          "Assistente",
          items.length
            ? items.length + " cobrança(s) vencida(s) pronta(s) para revisar."
            : "Nenhum lançamento a receber vencido encontrado.",
        );
      } else {
        const query = interpretFinance(value, lastQuery.current);
        if (!query?.intent || query.unsupported) return;
        const { intent, period = "default" } = query;
        const detailed = ["cash", "received", "paid", "expenses"].includes(
          intent,
        );
        if (detailed && !advanced)
          throw new Error(
            "Análises financeiras estão disponíveis nos planos Profissional e Empresarial.",
          );
        const data = await rpc("intelligence_finance", {
          p_org: org.id,
          p_advanced: detailed,
        });
        setReport(data);
        lastQuery.current = { intent, period };
        const previous = period === "previous";
        const periodLabel = previous
          ? "No mês anterior"
          : "Neste mês até " + data.as_of;
        const received = Number(
          previous ? data.previous_received : data.received,
        );
        const paid = Number(previous ? data.previous_paid : data.paid);
        const answers: Record<string, () => string> = {
          balances: () =>
            "Em aberto: " +
            money(data.receivable) +
            " a receber e " +
            money(data.payable) +
            " a pagar.",
          receivables: () =>
            period === "month"
              ? "A receber com vencimento neste mês: " +
                money(data.receivable_month) +
                "."
              : "Você tem " +
                money(data.receivable) +
                " a receber, dos quais " +
                money(data.overdue_income) +
                " estão vencidos. Com vencimento neste mês: " +
                money(data.receivable_month) +
                ".",
          payables: () =>
            "Você tem " +
            money(data.payable) +
            " a pagar, dos quais " +
            money(data.overdue_expense) +
            " estão vencidos.",
          overdue: () =>
            "Valores vencidos: " +
            money(data.overdue_income) +
            " a receber e " +
            money(data.overdue_expense) +
            " a pagar.",
          upcoming: () =>
            data.due_soon +
            " lançamento(s) em aberto com vencimento de hoje até sete dias à frente.",
          received: () =>
            periodLabel + ", você recebeu " + money(received) + ".",
          paid: () => periodLabel + ", você pagou " + money(paid) + ".",
          expenses: () =>
            [
              periodLabel + ", você pagou " + money(paid) + ".",
              ...(data.categories.length
                ? data.categories.map(
                    (row: { category: string; paid: number }) =>
                      row.category + ": " + money(row.paid),
                  )
                : ["Nenhuma despesa paga por categoria nesse período."]),
            ].join("\n"),
          cash: () =>
            [
              periodLabel +
                ", o resultado de caixa foi " +
                money(received - paid) +
                ".",
              "Recebido: " + money(received) + ". Pago: " + money(paid) + ".",
              ...(!previous
                ? [
                    "Mês anterior completo: " +
                      money(
                        Number(data.previous_received) -
                          Number(data.previous_paid),
                      ) +
                      " de resultado.",
                    "Caixa registrado mais valores em aberto: " +
                      money(
                        Number(data.recorded_cash) +
                          Number(data.receivable) -
                          Number(data.payable),
                      ) +
                      ". Esse cenário supõe que todas as contas em aberto serão liquidadas.",
                  ]
                : []),
              "O resultado de caixa considera as baixas. Lucro contábil exige outros dados.",
            ].join("\n"),
        };
        add("Assistente", answers[intent]());
      }
    } catch (error) {
      add(
        "Assistente",
        error instanceof Error ? error.message : "Não foi possível concluir.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function importFile(file: File) {
    if (!advanced || busy || preview || rule) return;
    add("Você", "Importar " + file.name);
    setBusy(true);
    try {
      const { readFinancialFile } = await import("./intelligence-import.mjs");
      const parsed = await readFinancialFile(file);
      const key = (row: {
        kind: string;
        name: string;
        amount?: number;
        due_date?: string | null;
      }) =>
        JSON.stringify([
          row.kind,
          normalize(row.name.trim()),
          Number(row.amount),
          row.due_date,
        ]);
      const existing = new Set(records.map(key));
      const rows = parsed.rows.filter((row: Entry) => !existing.has(key(row)));
      const duplicates = parsed.rows.length - rows.length;
      if (rows.length)
        setPreview({
          id: crypto.randomUUID(),
          rows: rows.map((row: Entry) => ({ ...row, import_row: true })),
        });
      add(
        "Assistente",
        [
          rows.length + " linha(s) válidas para revisar.",
          ...(duplicates
            ? [
                duplicates +
                  " possível(is) duplicidade(s) na empresa foram excluídas da prévia.",
              ]
            : []),
          ...parsed.issues.slice(0, 12),
          ...(parsed.issues.length > 12
            ? [
                "Outras " +
                  (parsed.issues.length - 12) +
                  " linhas precisam de correção.",
              ]
            : []),
          ...(parsed.issues.length
            ? [
                "Corrija o arquivo e importe novamente ou confirme somente as linhas válidas.",
              ]
            : []),
        ].join("\n"),
      );
    } catch (error) {
      add(
        "Assistente",
        error instanceof Error
          ? error.message
          : "Não foi possível ler a planilha.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!preview || busy) return;
    setBusy(true);
    try {
      const ids = await rpc("intelligence_create", {
        p_org: org.id,
        p_operation: preview.id,
        p_rows: preview.rows,
      });
      setPreview(undefined);
      add(
        "Assistente",
        ids.length +
          " registro(s) gravado(s). Abra o módulo correspondente para consultá-los.",
      );
      try {
        await reload();
      } catch {
        add(
          "Assistente",
          "Atualize a página para carregar os registros gravados.",
        );
      }
    } catch (error) {
      add(
        "Assistente",
        error instanceof Error ? error.message : "Falha ao gravar.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function saveRule() {
    if (!rule || busy) return;
    setBusy(true);
    try {
      await rpc("intelligence_reminder", {
        p_org: org.id,
        p_days: rule.days,
        p_enabled: rule.enabled,
      });
      add(
        "Assistente",
        rule.enabled ? "Lembrete diário ativado." : "Lembrete desativado.",
      );
      setRule(undefined);
      setInbox(await rpc("intelligence_inbox", { p_org: org.id }));
    } catch (error) {
      add(
        "Assistente",
        error instanceof Error
          ? error.message
          : "Não foi possível atualizar o lembrete.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {!embedded && <button
        type="button"
        className="primary intelligence-launcher"
        aria-expanded={open}
        onClick={() => {
          setDrawerOpen(!drawerOpen);
        }}
      >
        <Sparkles size={18} aria-hidden="true" /> Assistente Inteligente
      </button>}
      {open && (
        <aside className={"intelligence-panel" + (embedded ? " intelligence-panel-embedded" : "")} aria-label="MD Flux Intelligence">
          <header>
            <div>
              {embedded ? <h1>Assistente Inteligente</h1> : <h2>Assistente Inteligente</h2>}
              <small>{demo ? "Demonstração · dados fictícios" : "Área atual · " + (page || "Painel")}</small>
            </div>
            {!embedded && <button
              type="button"
              aria-label="Fechar assistente"
              onClick={() => {
                setDrawerOpen(false);
              }}
            >
              <X size={20} />
            </button>}
          </header>
          {!action && (financeRole || advanced) && <details className="intelligence-tools">
            <summary>Financeiro e ferramentas</summary>
            {financeRole && <div className="intelligence-suggestions">
              {[
                "Quanto tenho para receber?", "Quanto tenho para pagar?",
                ...(!demo ? ["Quais contas estão vencidas?"] : []),
                ...(advanced ? ["Analise meu caixa", "Preparar cobranças"] : []),
              ].map((item) => (
                <button key={item} type="button" disabled={busy || !!preview || !!rule} onClick={() => void run(item)}>{item}</button>
              ))}
              {advanced && <button type="button" disabled={busy || !!preview || !!rule}
                onClick={() => setRule({ days: inbox?.days_before ?? 2, enabled: inbox?.enabled ?? true })}>Lembretes gerais</button>}
            </div>}
            {advanced && (
              <label className="intelligence-note">
                Importar planilha (XLSX ou CSV)
                <input type="file" accept=".xlsx,.csv" disabled={busy || !!preview || !!rule} onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void importFile(file);
                }} />
                <small>Colunas: tipo, descrição, valor, vencimento.</small>
              </label>
            )}
          </details>}
          <div
            className="intelligence-history"
            ref={historyRef}
            role="log"
            aria-live="polite"
          >
            {embedded && !action && (
              <section className="intelligence-opening" aria-label="Mensagem inicial do assistente">
                <OpeningSummary firstName={firstName} records={records} financeRole={financeRole} />
              </section>
            )}
            {!action && (
              <section className="intelligence-opening" aria-label="Ações do assistente">
                <h2>O que você quer fazer?</h2>
                <div className="intelligence-suggestions">
                  {(Object.keys(actionLabels) as Action[]).filter((item) => item === "view" || (writable.length > 0 && (item !== "archive" || canArchive))).map((item) => (
                    <button key={item} type="button" disabled={busy || !!preview || !!rule} onClick={() => {
                      resetAction();
                      setAction(item);
                    }}>{actionLabels[item]}</button>
                  ))}
                </div>
                {!demo && <details className="intelligence-record-action">
                  <summary>Pedir ajuda à IA</summary>
                  <form onSubmit={(event) => { event.preventDefault(); void askForAction(); }}>
                    <label>Que ação você quer fazer?
                      <input value={request} onChange={(event) => setRequest(event.target.value)} maxLength={300}
                        placeholder="Exemplo: me mostre os clientes cadastrados" />
                    </label>
                    <small>Descreva a ação sem nomes ou dados pessoais. A IA abre a etapa correspondente.</small>
                    <button type="submit" className="primary" disabled={busy || !!preview || !!rule || !request.trim()}>Identificar ação</button>
                    {requestFeedback && <p role="status">{requestFeedback}</p>}
                  </form>
                </details>}
              </section>
            )}
            {messages.map((message, index) => (
              <p
                key={index}
                className={
                  message.role === "Você"
                    ? "intelligence-message intelligence-message-user"
                    : "intelligence-message intelligence-message-assistant"
                }
              >
                <strong>{message.role}</strong>
                <span style={{ whiteSpace: "pre-line" }}>{message.text}</span>
              </p>
            ))}
            {busy && <p>Processando…</p>}
            {rule && (
              <section aria-label="Prévia do lembrete">
                <label>Antecedência em dias <select value={rule.days} onChange={(event) => setRule({ ...rule, days: Number(event.target.value) })}>
                  {Array.from({ length: 31 }, (_, day) => <option key={day} value={day}>{day}</option>)}
                </select></label>
                <label><input type="checkbox" checked={rule.enabled} onChange={(event) => setRule({ ...rule, enabled: event.target.checked })} /> Ativar lembretes gerais</label>
                <strong>
                  {rule.enabled
                    ? "Alertar até " + rule.days + " dia(s) antes do vencimento"
                    : "Desativar lembretes de vencimento"}
                </strong>
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void saveRule()}
                >
                  Confirmar lembrete
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setRule(undefined)}
                >
                  Cancelar
                </button>
              </section>
            )}
            {collections.length > 0 && (
              <section aria-label="Cobranças para revisar">
                {collections.map((item) => {
                  const phone = contactNumber(item.phone);
                  const message =
                    "Olá" +
                    (item.client ? ", " + item.client : "") +
                    "! Podemos verificar o pagamento de " +
                    item.name +
                    " (" +
                    money(item.balance) +
                    "), com vencimento em " +
                    item.due_date +
                    "? Se já foi pago, por favor desconsidere.";
                  return (
                    <div key={item.id}>
                      <p>{message}</p>
                      {phone && (
                        <a
                          href={
                            "https://wa.me/" +
                            phone +
                            "?text=" +
                            encodeURIComponent(message)
                          }
                          target="_blank"
                          rel="noreferrer"
                        >
                          Revisar no WhatsApp
                        </a>
                      )}
                    </div>
                  );
                })}
              </section>
            )}
            {inbox && (
              <details>
                <summary>
                  Notificações (
                  {inbox.items.filter((item) => !item.read_at).length} não
                  lidas)
                </summary>
                <p>
                  {inbox.enabled
                    ? "Lembrete ativo · " + inbox.days_before + " dia(s) antes"
                    : "Lembretes desativados"}
                </p>
                <ul>
                  {inbox.items.map((item, index) => (
                    <li key={index}>
                      {item.name} · {item.due_date}
                    </li>
                  ))}
                </ul>
                {inbox.items.some((item) => !item.read_at) && (
                  <button
                    type="button"
                    onClick={() =>
                      rpc("intelligence_inbox", {
                        p_org: org.id,
                        p_mark_read: true,
                      })
                        .then(setInbox)
                        .catch(() =>
                          add(
                            "Assistente",
                            "Não foi possível marcar as notificações.",
                          ),
                        )
                    }
                  >
                    Marcar como lidas
                  </button>
                )}
              </details>
            )}
            {preview && (
              <section aria-label="Prévia da gravação">
                <strong>{preview.rows.length} registro(s)</strong>
                <ul>
                  {preview.rows.map((row, index) => (
                    <li key={index}>
                      {row.name}
                      {row.amount !== undefined && " · " + money(row.amount)}
                      {row.due_date && " · " + row.due_date}
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void confirm()}
                >
                  Confirmar gravação
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPreview(undefined)}
                >
                  Cancelar
                </button>
              </section>
            )}
            {action && (
              <section className="intelligence-opening intelligence-record-action" aria-label={actionLabels[action] + " registros"}>
                <h2>{actionLabels[action]}{kind ? " · " + modules[kind].name : ""}</h2>
                {!kind ? (
                  <div className="intelligence-suggestions" aria-label="Tipos de registro">
                    {actionKinds.map((key) => (
                      <button key={key} type="button" onClick={() => {
                        setKind(key);
                        if (action === "create") openDraft(newDraft(key));
                      }}>{modules[key].name}</button>
                    ))}
                  </div>
                ) : draft ? (
                  draft.pickingField ? (
                    <>
                      <h3>Qual campo deseja editar?</h3>
                      <div className="intelligence-suggestions">
                        {fields.map((item) => (
                          <button key={item.key} type="button" onClick={() => openDraft({ ...draft, pickingField: false, editing: item.key })}>{item.label}</button>
                        ))}
                      </div>
                    </>
                  ) : field ? (
                    <form key={field.key} onSubmit={(event) => { event.preventDefault(); applyAnswer(fieldValue); }}>
                      <h3>{fieldIndex + 1} de {fields.length} · {field.label}</h3>
                      {field.hint && !field.hint.includes("digite pular") && <p>{field.hint}</p>}
                      {field.choices ? (
                        <select aria-label={field.label} value={fieldValue} onChange={(event) => setFieldValue(event.target.value)}>
                          <option value="" disabled>{field.choices.length ? "Selecione uma opção" : "Nenhum cadastro disponível"}</option>
                          {field.choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                        </select>
                      ) : (
                        <input aria-label={field.label} id="assistant-record-value"
                          type={field.type === "date" || field.type === "email" ? field.type : field.type === "datetime" ? "datetime-local" : "text"}
                          inputMode={field.type === "integer" ? "numeric" : ["money", "number", "signed"].includes(field.type || "") ? "decimal" : undefined}
                          maxLength={field.key === "name" ? 200 : 2000} value={fieldValue}
                          onChange={(event) => setFieldValue(event.target.value)} />
                      )}
                      <div className="intelligence-suggestions">
                        <button type="submit" className="primary" disabled={busy || !fieldValue}>Continuar</button>
                        {field.optional && <button type="button" onClick={() => applyAnswer("", true)} disabled={busy}>Pular</button>}
                        {(draft.row || fieldIndex > 0) && <button type="button" disabled={busy} onClick={() => openDraft({
                          ...draft,
                          editing: draft.row ? undefined : fields[fieldIndex - 1].key,
                          pickingField: !!draft.row,
                        })}>Voltar</button>}
                      </div>
                    </form>
                  ) : (
                    <section aria-label="Revisão do registro">
                      <h3>Confira antes de salvar</h3>
                      <dl>{fields.map((item) => (
                        <div key={item.key}><dt>{item.label}</dt><dd>{showValue(item, draft.values[item.key])}</dd></div>
                      ))}</dl>
                      <div className="intelligence-suggestions">
                        <button type="button" className="primary" disabled={busy} onClick={() => void confirmRecord()}>{draft.row ? "Salvar alterações" : "Salvar registro"}</button>
                        <button type="button" disabled={busy} onClick={() => openDraft({ ...draft, pickingField: true })}>Corrigir campo</button>
                      </div>
                    </section>
                  )
                ) : activeRecord ? (
                  action === "archive" ? (
                    <section aria-label="Confirmação de arquivamento">
                      <h3>Arquivar {activeRecord.name}?</h3>
                      <p>O registro sai da lista ativa e o histórico é mantido.</p>
                      <button type="button" disabled={busy || !active} onClick={() => void confirmArchive()}>Confirmar arquivamento</button>
                    </section>
                  ) : active && viewed && (
                    <section aria-label="Dados do registro">
                      <h3>{active.name}</h3>
                      <dl>{chatFields(viewed, records, org).map((item) => (
                        <div key={item.key}><dt>{item.label}</dt><dd>{showValue(item, viewed.values[item.key])}</dd></div>
                      ))}</dl>
                      {canOpenRecordForm(active.kind) && <button type="button" onClick={() => { setAction("edit"); openDraft(newDraft(active.kind, active)); }}>Editar este registro</button>}
                    </section>
                  )
                ) : (
                  <section aria-label="Lista de registros">
                    <label>Buscar por nome <input type="search" value={search} onChange={(event) => { setSearch(event.target.value); setResultPage(0); }} /></label>
                    {results.length ? (
                      <>
                        <ul>{results.slice(resultPage * RECORDS_PER_PAGE, (resultPage + 1) * RECORDS_PER_PAGE).map((record) => (
                          <li key={record.id}>
                            <button type="button" onClick={() => {
                              setActiveRecord(record);
                              setFieldError("");
                              if (action === "edit") openDraft(newDraft(record.kind, record));
                            }}>{record.name}</button>
                            {" · "}{labels[record.status] || record.status}
                          </li>
                        ))}</ul>
                        {results.length > RECORDS_PER_PAGE && <div className="intelligence-suggestions">
                          <button type="button" disabled={!resultPage} onClick={() => setResultPage(resultPage - 1)}>Anterior</button>
                          <span>Página {resultPage + 1} de {Math.ceil(results.length / RECORDS_PER_PAGE)}</span>
                          <button type="button" disabled={(resultPage + 1) * RECORDS_PER_PAGE >= results.length} onClick={() => setResultPage(resultPage + 1)}>Próxima</button>
                        </div>}
                      </>
                    ) : <p>Nenhum registro encontrado.</p>}
                  </section>
                )}
                {fieldError && <p className="error" role="alert">{fieldError}</p>}
                {activeRecord && !draft && <button type="button" disabled={busy} onClick={() => { setActiveRecord(undefined); setFieldError(""); }}>Voltar à lista</button>}
                {kind && !draft && !activeRecord && <button type="button" onClick={() => { setKind(undefined); setSearch(""); setResultPage(0); }}>Trocar tipo de registro</button>}
                <button type="button" disabled={busy} onClick={resetAction}>{draft || action === "archive" ? "Cancelar" : "Voltar às ações"}</button>
              </section>
            )}
          </div>
          {report?.overdue_income > 0 && (
            <small className="intelligence-note">
              Recebimentos vencidos · {money(report.overdue_income)}
            </small>
          )}
        </aside>
      )}
    </>
  );
}

function OpeningSummary({ firstName, records, financeRole }: {
  firstName: string;
  records: Row[];
  financeRole: boolean;
}) {
  const now = new Date();
  const zone = "America/Sao_Paulo";
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short" }).format(now);
  const month = today.slice(0, 7);
  const monthLabel = new Intl.DateTimeFormat("pt-BR", { timeZone: zone, month: "long", year: "numeric" }).format(now);
  const todayLabel = new Intl.DateTimeFormat("pt-BR", { timeZone: zone, dateStyle: "long" }).format(now);
  const formatDay = (date: string) => date.slice(0, 10).split("-").reverse().join("/");
  const cents = (amount: unknown) => Math.round((Number(amount) || 0) * 100);
  const active = records.filter((row) => !["canceled", "archived"].includes(row.status));
  const finance = financeRole ? active.filter((row) => row.kind === "income" || row.kind === "expense") : [];
  let received = 0, paid = 0, receivable = 0, payable = 0, projected = 0;
  const commitments: { id: string; name: string; date: string; label: string; balance?: number }[] = [];

  for (const row of finance) {
    const income = row.kind === "income";
    for (const payment of row.data?.settlements || []) {
      const date = String(payment.date);
      if (!date.startsWith(month) || date > today) continue;
      if (income) received += cents(payment.amount);
      else paid += cents(payment.amount);
    }
    const balance = Math.max(0, cents(row.amount) - cents(row.paid));
    if (!balance) continue;
    if (income) receivable += balance;
    else payable += balance;
    if (row.due_date?.startsWith(month)) projected += income ? balance : -balance;
    if (row.due_date) commitments.push({
      id: row.id, name: row.name, date: row.due_date, label: income ? "Receber" : "Pagar", balance,
    });
  }
  for (const row of active) {
    if (row.kind !== "order" || row.status === "completed") continue;
    const date = String(row.data?.scheduled || row.due_date || "");
    if (date.slice(0, 10) >= today) commitments.push({ id: row.id, name: row.name, date, label: "Serviço" });
  }
  const late = commitments.filter(({ date }) => date.slice(0, 10) < today);
  const upcoming = commitments.filter(({ date }) => date.slice(0, 10) >= today)
    .sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5);
  const cash = received - paid;
  const quotes = active.filter((row) => row.kind === "quote" && ["draft", "sent", "pending"].includes(row.status)).length;
  const orders = active.filter((row) => row.kind === "order" && row.status !== "completed").length;
  const metrics = [
    ["Receitas recebidas", received], ["Despesas pagas", paid], ["Resultado de caixa", cash],
    ["Em aberto a receber", receivable], ["Em aberto a pagar", payable], ["Caixa projetado no mês", cash + projected],
  ] as const;

  return (
    <>
      <p className="opening-greeting">Olá{firstName ? ", " + firstName : ""}! Hoje é {todayLabel}.</p>
      {financeRole && (
        <>
          <h2>Resumo financeiro de {monthLabel}</h2>
          <dl className="opening-metrics">
            {metrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{money(value / 100)}</dd></div>)}
          </dl>
          <p>A projeção soma o caixa realizado e as contas em aberto com vencimento neste mês.</p>
          {late.length > 0 && <p>Você tem {late.length} {late.length === 1 ? "conta vencida" : "contas vencidas"}.</p>}
        </>
      )}
      <h2>Próximos compromissos</h2>
      {upcoming.length > 0 ? (
        <ul className="opening-commitments">
          {upcoming.map(({ id, name, date, label, balance }) => (
            <li key={id}>
              <span><strong>{name}</strong><small>{formatDay(date)}{date.length > 10 ? " às " + date.slice(11, 16) : ""} · {label}</small></span>
              {balance !== undefined && <b>{money(balance / 100)}</b>}
            </li>
          ))}
        </ul>
      ) : <p>Não encontrei próximos compromissos nos registros disponíveis.</p>}
      {(quotes > 0 || orders > 0) && <p>Para acompanhar: {quotes} orçamento(s) em andamento e {orders} ordem(ns) de serviço aberta(s).</p>}
    </>
  );
}
