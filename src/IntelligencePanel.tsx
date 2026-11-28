import { useEffect, useRef, useState } from "react";
import { Sparkles, X } from "lucide-react";
import { contactNumber } from "./commercial.mjs";
import { endpoint, rpc } from "./api";
import { money, summarize } from "./domain.mjs";
import { interpretFinance, normalize, smallTalk } from "./intelligence.mjs";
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
const recordWords: Record<Kind, RegExp> = {
  client: /\bclientes?\b/, supplier: /\bfornecedores?\b|\bfornecedor\b/,
  quote: /\borcamentos?\b/, proposal: /\bpropostas?\b/, contract: /\bcontratos?\b/,
  order: /\b(?:os|ordens? de servico)\b/,
  income: /\b(?:entradas?|receitas?|contas? a receber)\b/,
  expense: /\b(?:saidas?|despesas?|boletos?|contas? a pagar)\b/,
  product: /\b(?:produtos?|servicos?)\b/, ticket: /\bchamados?\b/,
};
const financeShortcuts: Record<string, string> = {
  receivables: "Quanto tenho para receber?", payables: "Quanto tenho para pagar?",
  overdue: "Quais contas estão vencidas?", cash: "Analise meu caixa",
  collections: "Preparar cobranças", upcoming: "Quais contas vencem nos próximos 7 dias?",
};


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
  const conversationLock = useRef(false);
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

  function localIntent(message: string) {
    const words = normalize(message);
    const type = kinds.find((key) => recordWords[key].test(words));
    const verb = /\b(arquiv\w*|exclu\w*|apag\w*|edit\w*|alter\w*|atualiz\w*|corrig\w*|cadastr(?:ar|a|e|em)|cri(?:ar|a|e|em)|lanc\w*|registr\w*|list\w*|mostr\w*|consult\w*|exib\w*|visualiz\w*|ver)\b/.exec(words)?.[1];
    if (!type) return null;
    if (!verb) return /^(?:quais|quantos|quantas|quem|meus|minhas|cadastros)\b/.test(words) ? { action: "view", kind: type } : null;
    const operation = /^(arquiv|exclu|apag)/.test(verb) ? "archive" : /^(edit|alter|atualiz|corrig)/.test(verb) ? "edit" : /^(cadastr|cri|lanc|registr)/.test(verb) ? "create" : "view";
    return { action: operation, kind: type };
  }

  function relevantRecords(recordKind: Kind, message: string) {
    const pool = records.filter((item) => item.kind === recordKind && !item.archived);
    const query = " " + normalize(message).replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
    const matches = pool.filter((item) => {
      const name = normalize(item.name).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      return name.length > 1 && query.includes(" " + name + " ");
    });
    return matches;
  }

  async function sendConversation() {
    if (conversationLock.current) return;
    conversationLock.current = true;
    try {
      await submitConversation();
    } finally {
      conversationLock.current = false;
    }
  }

  async function submitConversation() {
    const message = request.trim();
    if (!message || busy || preview || rule) return;
    setRequest("");
    add("Você", message);
    const words = normalize(message);
    const confirmed = /^(sim|confirmar|confirmo|salvar|gravar)( registro| cadastro| alteracoes| arquivamento)?[.!]?$/.test(words);
    if (/^(cancelar|cancela|desistir)$/.test(words) && action) {
      resetAction();
      add("Assistente", "Operação cancelada.");
      return;
    }
    if (confirmed && action === "archive" && activeRecord) {
      await confirmArchive();
      return;
    }
    if (draft) {
      if (!draft.row && /^(revisar|ver previa|sem outros dados|pular opcionais)[.!]?$/.test(words)) {
        const values = { ...draft.values };
        for (const item of fields) {
          if (item.optional && values[item.key] === undefined) values[item.key] = "";
        }
        const remaining = fields.find((item) => values[item.key] === undefined);
        openDraft({ ...draft, values, pickingField: false, editing: undefined });
        add("Assistente", remaining
          ? "Ainda preciso de " + remaining.label.toLowerCase() + " para preparar a prévia."
          : "Confira a prévia. Diga salvar para gravar ou escolha o campo que deseja corrigir.");
        return;
      }
      if (draft.pickingField) {
        const separator = message.indexOf(":");
        const fieldName = separator < 0 ? message : message.slice(0, separator);
        const replacement = separator < 0 ? undefined : message.slice(separator + 1).trim();
        const name = normalize(fieldName).replace(/^(?:corrigir|editar|alterar)\s+/, "");
        const possible = fields.filter((item) => name && (normalize(item.label).includes(name) || item.key === name));
        if (possible.length === 1) {
          const selected = possible[0];
          if (replacement) {
            try {
              const value = selected.choices ? selected.choices.find((item) => normalize(item.label) === normalize(replacement))?.value : answer(selected, replacement, draft);
              if (!value) throw new Error("Escolha uma das opções para esse campo.");
              openDraft({ ...draft, values: { ...draft.values, [selected.key]: value }, pickingField: false, editing: undefined });
              add("Assistente", "Valor atualizado na prévia. Confira e diga salvar para aplicar.");
            } catch (error) {
              setFieldError(error instanceof Error ? error.message : "Confira o valor.");
            }
          } else {
            openDraft({ ...draft, pickingField: false, editing: selected.key });
            add("Assistente", "Qual é o novo valor de " + selected.label.toLowerCase() + "?");
          }
        } else add("Assistente", "Qual campo deseja editar? Você pode digitar o nome do campo ou selecioná-lo.");
        return;
      }
      if (!field) {
        if (confirmed) await confirmRecord();
        else {
          openDraft({ ...draft, pickingField: true });
          add("Assistente", "Diga salvar para gravar ou selecione o campo que deseja corrigir.");
        }
        return;
      }
      if (field.optional && /^(pular|nenhum|sem|sem vinculo|sem lembrete)$/.test(words)) {
        applyAnswer("", true);
        return;
      }
      const options = field.choices;
      if (options) {
        const matches = options.filter((option) => [option.label, option.value].some((label) => normalize(label) === words));
        const chosen = matches.length === 1 ? matches[0] : /^\d+$/.test(words) ? options[Number(words) - 1] : undefined;
        if (!chosen) {
          setFieldError("Escolha uma das opções para " + field.label.toLowerCase() + ".");
          return;
        }
        applyAnswer(chosen.value);
      } else applyAnswer(message);
      return;
    }
    if (/\b(nao|nunca)\b/.test(words)) {
      add("Assistente", "Certo. Nenhuma alteração foi feita.");
      return;
    }
    if (kind && action && !activeRecord && action !== "create" && !localIntent(message)) {
      const found = relevantRecords(kind, message);
      if (found.length === 1) {
        setActiveRecord(found[0]);
        if (action === "edit") openDraft(newDraft(kind, found[0]));
        if (action === "archive") add("Assistente", "Confirme se deseja arquivar " + found[0].name + ".");
        return;
      }
      if (found.length > 1) {
        if (found.every((item) => item.name === found[0].name)) setSearch(found[0].name);
        add("Assistente", "Encontrei mais de um registro. Selecione na lista.");
        return;
      }
    }
    const correction = /^(?:por favor[,\s]+)?(?:edite|editar|altere|alterar|atualize|atualizar|mude|troque|corrija|corrigir)\s+(?:o\s+)?(nome|e-?mail|telefone)(?:\s+(?:do|da)\s+(?:cliente|fornecedor)\s+|\s*:\s*)(.+?)\s+para\s+(.+?)\s*$/iu.exec(message);
    const correctedContacts = correction ? records.filter((item) =>
      (item.kind === "client" || item.kind === "supplier") && !item.archived && normalize(item.name.trim()) === normalize(correction[2].trim())
    ) : [];
    if (correction && !correctedContacts.length) {
      add("Assistente", "Não encontrei esse contato pelo nome completo. Confira o nome no cadastro e tente novamente.");
      return;
    }
    if (correctedContacts.length > 1 && !localIntent(message)) {
      add("Assistente", "Encontrei mais de um contato com esse nome. Informe se é cliente ou fornecedor e selecione o registro.");
      return;
    }
    const greeting = smallTalk(message);
    if (greeting) {
      add("Assistente", greeting);
      return;
    }
    setBusy(true);
    try {
      // The server forwards only navigation vocabulary to the model.
      let suggestion = demo ? null : await endpoint("intelligence-cloud", { org: org.id, message }).catch(() => null);
      const explicit = localIntent(message);
      if (correction) suggestion = { action: "edit", kind: explicit?.kind ?? correctedContacts[0]?.kind };
      if (!suggestion?.action) suggestion = explicit;
      if (!suggestion?.action && action === "view" && activeRecord && /^(corrig|edit|alter|atualiz)\w*\s/.test(words)) {
        suggestion = { action: "edit", kind: activeRecord.kind };
      }
      const financial = interpretFinance(message, lastQuery.current);
      const recognizedFinance = financial?.intent && !financial.unsupported;
      if (suggestion?.action === "finance" || (recognizedFinance && !explicit && (!suggestion?.action || suggestion.action === "view"))) {
        if (!financeRole) throw new Error("Seu perfil não permite consultar o financeiro.");
        if (financial?.unsupported) throw new Error("Esse período ainda não está disponível no chat. Você pode consultar o mês atual ou, para valores recebidos, pagos e resultado de caixa, o mês anterior.");
        const shortcut = suggestion?.kind && Object.hasOwn(financeShortcuts, suggestion.kind) ? financeShortcuts[suggestion.kind] : message;
        resetAction();
        await run(recognizedFinance && suggestion?.kind !== "collections" ? message : shortcut, true);
        return;
      }
      if (!suggestion || !Object.hasOwn(actionLabels, suggestion.action) || !Object.hasOwn(modules, suggestion.kind)) {
        add("Assistente", "Não consegui identificar o pedido. Diga qual informação quer consultar ou qual registro quer cadastrar, editar ou arquivar.");
        return;
      }
      const nextAction = suggestion.action as Action;
      const nextKind = suggestion.kind as Kind;
      if ((nextAction !== "view" && !canOpenRecordForm(nextKind)) || (nextAction === "archive" && !canArchive)) {
        throw new Error("Seu perfil não permite esta ação.");
      }
      resetAction();
      setAction(nextAction);
      setKind(nextKind);
      if (nextAction === "create") {
        const next = newDraft(nextKind);
        const match = /^\s*(?:por favor[,\s]+)?(?:cadastre|cadastra|cadastrar|registre|crie|adicione)\s+(?:um[a]?\s+)?(?:cliente|fornecedor)\s+(?:(chamad[oa]|de nome|com (?:o )?nome)\s+)?["“]?([\p{L}][\p{L}\p{M} .&'’-]{0,199}?)["”]?[.!]?\s*$/iu.exec(message);
        const name = match?.[2]?.trim();
        if (name && (match?.[1] || name.includes(" ")) && explicit?.action === "create" && explicit.kind === nextKind &&
            (nextKind === "client" || nextKind === "supplier") &&
            !/\b(com|para|e|novo|nova|teste|qualquer|cpf|cnpj|telefone|email|endereco|whatsapp|observacao|edite|mostre|arquive)\b/.test(normalize(name))) {
          next.values.name = name;
          next.values.status = "active";
          await saveRecords(next.operation, buildRows(next, org, true));
          resetAction();
          add("Assistente", name + " foi cadastrado. Você pode adicionar outros dados pedindo para editar o cadastro.");
        } else {
          const fields = chatFields(next, records, org);
          const fill = (key: string, value: string | undefined) => {
            const field = fields.find((item) => item.key === key);
            if (field && value) {
              try {
                next.values[key] = field.choices ? value : answer(field, value, next);
              } catch {
                // The conversation will ask for any value that failed validation.
              }
            }
          };
          if (nextKind === "income" || nextKind === "expense") {
            const amounts = [...message.matchAll(/R\$\s*(\d+(?:\.\d{3})*(?:,\d{1,2})?)/gi)];
            if (amounts.length === 1 && !/\b(por parcela|cada parcela)\b/.test(words)) {
              fill("amount", amounts[0][1]);
              const description = /(?:^|\s)(?:entrada|sa[ií]da|receita|despesa|boleto|conta a (?:pagar|receber))\s+(?:de\s+)?(.+?)\s+(?:de|no valor de|por)\s+R\$/i.exec(message);
              fill("name", description?.[1]);
            }
            const dates = [...message.matchAll(/\b(?:venc[ií]vel|vence|vencimento|vencendo)(?:\s+(?:em|no dia|dia))?\s+(\d{1,2}\/\d{1,2}\/\d{4}|hoje|amanh[aã])(?=\s|[,.!?;]|$)/gi)];
            if (dates.length === 1) fill("due", dates[0][1]);
            const installments = /\b(?:em\s+)?(\d{1,3})\s*(?:parcelas(?: mensais)?|x)\b/.exec(words);
            if (installments && Number(installments[1]) >= 2 && Number(installments[1]) <= 300 && !/\b(por parcela|cada parcela|semanais|quinzenais)\b/.test(words)) {
              fill("mode", "installments");
              next.values.count = installments[1];
            } else if (/\b(a vista|sem parcelas|parcela unica)\b/.test(words)) fill("mode", "single");
            const reminder = /\b(?:lembrete|lembre|avise)(?:\s+(?:em|no dia|dia))?\s+(\d{1,2}\/\d{1,2}\/\d{4}|hoje|amanh[aã])(?=\s|[,.!?;]|$)/i.exec(message);
            if (next.values.due) fill("reminder", reminder?.[1]);
          }
          openDraft(next);
          add("Assistente", Object.keys(next.values).length
            ? "Preenchi os dados que identifiquei. Diga revisar para pular os campos opcionais."
            : "Vamos criar o registro. Responda no chat à pergunta da etapa atual.");
        }
        return;
      }
      const matches = correction ? correctedContacts.filter((item) => item.kind === nextKind)
        : action === "view" && activeRecord?.kind === nextKind && !explicit && nextAction === "edit" ? [activeRecord]
        : relevantRecords(nextKind, message);
      if (matches.length === 1) {
        setActiveRecord(matches[0]);
        if (nextAction === "edit") {
          const next = newDraft(nextKind, matches[0]);
          const key = correction && ({ nome: "name", email: "email", telefone: "phone" } as Record<string, string>)[normalize(correction[1]).replace("-", "")];
          const target = key && chatFields(next, records, org).find((item) => item.key === key);
          if (target && correction && (nextKind === "client" || nextKind === "supplier") && !/[\r\n;]|\b(e tamb[eé]m|e (?:edite|mude|altere|apague)|para .+ para)\b/i.test(correction[3])) {
            next.values[target.key] = answer(target, correction[3], next);
            await saveRecords(next.operation, buildRows(next, org, true));
            resetAction();
            add("Assistente", "Alterei " + target.label.toLowerCase() + " no cadastro de " + matches[0].name + ".");
            return;
          }
          openDraft(next);
          add("Assistente", "Encontrei " + matches[0].name + ". Diga o campo que quer alterar ou use o formato campo: novo valor.");
        } else if (nextAction === "archive") add("Assistente", "Confirme se deseja arquivar " + matches[0].name + ".");
      } else if (matches.length > 1) {
        if (matches.every((item) => item.name === matches[0].name)) setSearch(matches[0].name);
        add("Assistente", "Encontrei mais de um registro. Selecione na lista.");
      } else if (nextAction !== "view") add("Assistente", "Qual registro? Digite o nome ou selecione na lista.");
    } catch (error) {
      resetAction();
      add("Assistente", error instanceof Error ? error.message : "Não foi possível concluir o pedido.");
    } finally {
      setBusy(false);
    }
  }

  async function run(value: string, fromConversation = false) {
    if ((!fromConversation && (busy || action)) || preview || rule || !financeRole) return;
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
                <details>
                  <summary>Ações rápidas</summary>
                  <div className="intelligence-suggestions">
                  {(Object.keys(actionLabels) as Action[]).filter((item) => item === "view" || (writable.length > 0 && (item !== "archive" || canArchive))).map((item) => (
                    <button key={item} type="button" disabled={busy || !!preview || !!rule} onClick={() => {
                      resetAction();
                      setAction(item);
                    }}>{actionLabels[item]}</button>
                  ))}
                  </div>
                </details>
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
          <form onSubmit={(event) => { event.preventDefault(); void sendConversation(); }}>
            <input aria-label="Mensagem para o assistente" value={request} maxLength={300}
              onChange={(event) => setRequest(event.target.value)}
              placeholder={field ? field.label : "O que você precisa fazer no seu negócio?"}
              disabled={busy || !!preview || !!rule} />
            <button className="primary" type="submit" disabled={busy || !!preview || !!rule || !request.trim()}>Enviar</button>
          </form>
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
