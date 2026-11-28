import { installments, localDate, normalize, parseAmount, parseDue } from "./intelligence.mjs";
import { money, total } from "./domain.mjs";
import { documentKinds, labels, modules, type Kind, type Org, type Row } from "./model";

type Choice = { value: string; label: string };
type Field = { key: string; label: string; hint?: string; optional?: boolean; choices?: Choice[]; type?: "date" | "datetime" | "money" | "number" | "integer" | "signed" | "email" | "document"; max?: number };
export type ChatDraft = { kind: Kind; row?: Row; values: Record<string, string>; operation: string; editing?: string; pickingField?: boolean; committing?: boolean };
export type ChatSelection = { kind: Kind; candidates?: Row[] };

export const chatKinds: Record<Kind, string> = {
  client: "cliente", supplier: "fornecedor", quote: "orçamento", proposal: "proposta", contract: "contrato",
  order: "ordem de serviço", income: "entrada", expense: "saída", product: "produto ou serviço", ticket: "chamado",
};

export const aliases: Record<string, Kind> = {
  cliente: "client", fornecedor: "supplier", orcamento: "quote", proposta: "proposal", contrato: "contract",
  os: "order", "o.s.": "order", "ordem de servico": "order", entrada: "income", receita: "income", "conta a receber": "income",
  saida: "expense", despesa: "expense", boleto: "expense", "conta a pagar": "expense", produto: "product", servico: "product", chamado: "ticket",
};

export function pickChoice(text: string, choices: Choice[], partial = false) {
  const query = normalize(text);
  const byNumber = /^\d+$/.test(text) ? choices[Number(text) - 1] : undefined;
  if (byNumber) return byNumber.value;
  const equal = choices.filter((choice) => [choice.label, choice.value].some((value) => normalize(value) === query));
  const matches = equal.length || !partial ? equal : choices.filter((choice) => normalize(choice.label).includes(query));
  if (matches.length === 1) return matches[0].value;
  if (matches.length > 1) throw new Error("Há mais de um resultado. Digite o número ou o nome completo.");
  throw new Error("Nenhuma opção corresponde. Digite o número ou o nome da opção.");
}

const optional = (key: string, label: string, type?: Field["type"]): Field => ({ key, label, type, optional: true });
const finance = (kind: Kind) => kind === "income" || kind === "expense";
const contact = (kind: Kind) => kind === "client" || kind === "supplier";
const selections = (values: string[]): Choice[] => values.map((value) => ({ value, label: labels[value] || value }));
export const dateLabel = (value: string) => value.split("-").reverse().join("/");
const numberLabel = (value: unknown) => String(value ?? "").replace(".", ",");

export function newDraft(kind: Kind, row?: Row): ChatDraft {
  const values: Record<string, string> = {};
  if (row) {
    const data = row.data || {};
    for (const [key, value] of Object.entries(data)) if (["string", "number"].includes(typeof value)) values[key] = typeof value === "number" ? numberLabel(value) : String(value);
    Object.assign(values, { name: row.name, status: row.status, due: row.due_date || "", amount: numberLabel(row.amount), paid: numberLabel(row.paid), reminder: data.assistant_reminder_date || "", items: String(data.items?.length || 0) });
    (data.items || []).forEach((item: { name: string; qty: number; price: number }, index: number) => {
      values["item_" + index + "_name"] = item.name;
      values["item_" + index + "_qty"] = numberLabel(item.qty);
      values["item_" + index + "_price"] = numberLabel(item.price);
    });
  }
  return { kind, row, values, operation: crypto.randomUUID(), pickingField: !!row };
}

export function chatFields(draft: ChatDraft, rows: Row[], org: Org): Field[] {
  const { kind, values, row } = draft;
  const link = (target: Kind, key: string, label: string): Field => ({
    ...optional(key, label),
    choices: rows.filter((item) => item.kind === target && !item.archived).map((item) => ({ value: item.id, label: item.name })),
    hint: "Informe o nome do cadastro ou digite pular.",
  });
  const name: Field = { key: "name", label: contact(kind) ? "Nome ou razão social" : "Título ou descrição" };
  const status: Field = { key: "status", label: "Status", choices: selections(modules[kind].statuses) };
  if (contact(kind)) return [name, status, optional("document", "CPF ou CNPJ", "document"), optional("phone", "WhatsApp ou telefone"), optional("email", "E-mail", "email"), optional("address", "Endereço"), optional("notes", "Observações")];
  if (finance(kind)) return [name, kind === "income" ? link("client", "client_id", "Cliente vinculado") : link("supplier", "supplier_id", "Fornecedor vinculado"),
    { key: "amount", label: "Valor total", type: "money", hint: "Exemplo: 1.250,50." },
    ...(!row ? [{ key: "mode", label: "À vista ou parcelado?", choices: [{ value: "single", label: "À vista" }, { value: "installments", label: "Parcelado" }] }] : []),
    ...(!row && values.mode === "installments" ? [{ key: "count", label: "Quantas parcelas mensais?", type: "integer", max: 300 } as Field] : []),
    { key: "due", label: !row && values.mode === "installments" && Number(values.count) > 1 ? "Primeiro vencimento" : "Vencimento", type: "date", hint: "Use DD/MM/AAAA. Você também pode responder hoje ou amanhã." },
    { ...optional("reminder", "Data do lembrete no MD Flux", "date"), hint: "Use DD/MM/AAAA ou digite pular. As próximas parcelas usam a mesma antecedência." },
    optional("paid", kind === "income" ? "Valor já recebido" : "Valor já pago", "money"),
    optional("settlement_date", kind === "income" ? "Data do recebimento" : "Data do pagamento", "date"),
    optional("category", "Categoria"), ...(kind === "expense" ? [link("client", "client_id", "Cliente vinculado")] : []), link("order", "order_id", "Ordem de serviço vinculada"), optional("notes", "Observações")
  ].filter((field) => (field.key !== "settlement_date" || Number((values.paid || "0").replace(",", ".")) > 0) && (field.key !== "reminder" || org.subscription.plan !== "essencial")) as Field[];
  if (kind === "product") return [name, status, { key: "type", label: "Tipo", choices: [{ value: "service", label: "Serviço" }, { value: "product", label: "Produto" }, { value: "material", label: "Material" }] }, optional("unit", "Unidade"), optional("cost", "Custo unitário", "money"), optional("amount", "Preço de venda", "money"), optional("category", "Categoria"), ...(org.subscription.plan !== "essencial" ? [{ ...optional("stock_delta", "Movimentação de estoque", "signed"), hint: "Quantidade positiva para entrada ou negativa para saída." }] : []), optional("notes", "Observações")];
  if (kind === "ticket") return [name, status, optional("category", "Categoria"), { key: "priority", label: "Prioridade", choices: selections(["Baixa", "Normal", "Alta", "Crítica"]) }, { key: "description", label: "Descrição do problema" }, optional("notes", "Observações")];
  const fields: Field[] = [name, status, link("client", "client_id", "Cliente vinculado"), optional("due", kind === "order" ? "Previsão de conclusão" : "Validade", "date"), optional("scope", "Escopo ou descrição do serviço"),
    { ...optional("items", "Quantos itens deseja lançar?", "integer"), max: 100, hint: "Informe um número ou digite pular para indicar somente o valor total." },
  ];
  const count = Number(values.items || 0);
  for (let i = 0; i < count; i++) {
    const label = "Item " + (i + 1) + " · ";
    fields.push({ key: "item_" + i + "_name", label: label + "descrição" }, { key: "item_" + i + "_qty", label: label + "quantidade", type: "number" }, { key: "item_" + i + "_price", label: label + "preço unitário", type: "money" });
  }
  fields.push(count ? optional("discount", "Desconto em reais", "money") : optional("amount", "Valor total", "money"), optional("terms", "Condições ou cláusulas"));
  if (kind === "order") fields.push(optional("responsible", "Responsável"), optional("address", "Local do serviço"), optional("scheduled", "Data e hora do atendimento", "datetime"), optional("started", "Data de início", "date"), optional("completed", "Data de conclusão", "date"), { ...optional("priority", "Prioridade"), choices: selections(["Baixa", "Normal", "Alta", "Urgente"]) }, optional("estimated_cost", "Custo estimado", "money"), optional("checklist", "Checklist do serviço"), optional("confirmation", "Confirmação do cliente"));
  return [...fields, optional("notes", "Observações")];
}

function cents(text: string) {
  return /^(?:R\$\s*)?0(?:,0{1,2})?$/i.test(text) || !text ? 0 : parseAmount(text);
}

export function answer(field: Field, raw: string, draft: ChatDraft) {
  const text = raw.trim();
  const key = normalize(text);
  if (["pular", "deixar em branco", "sem vinculo", "nenhum", "sem lembrete"].includes(key)) {
    if (field.optional) return "";
    throw new Error("Essa informação é obrigatória.");
  }
  if (field.key === "mode" && ["sim", "nao"].includes(key)) return key === "sim" ? "installments" : "single";
  if (field.choices) return pickChoice(text, field.choices, ["client_id", "supplier_id", "order_id"].includes(field.key));
  if (field.type === "date") {
    const date = parseDue(text);
    if (field.key === "reminder" && (date < localDate() || (draft.values.due && date > draft.values.due))) throw new Error("O lembrete deve ser entre hoje e o vencimento.");
    return date;
  }
  if (field.type === "datetime") {
    const time = /^(\S+)\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
    if (!time) throw new Error("Informe DD/MM/AAAA HH:MM.");
    return parseDue(time[1]) + "T" + time[2] + ":" + time[3];
  }
  if (field.type === "money") {
    const value = cents(text);
    if (finance(draft.kind) && field.key === "amount" && value <= 0) throw new Error("O valor total deve ser maior que zero.");
    return numberLabel(value / 100);
  }
  if (field.type === "integer") {
    const num = field.key === "count" && ["a vista", "nao"].includes(key) ? "1" : key.replace(/^(?:em\s+)?(\d+)(?:\s*(?:x|parcelas?)(?:\s+mensais)?)?$/, "$1");
    if (!/^\d+$/.test(num) || Number(num) < (field.optional ? 0 : 1) || Number(num) > (field.max || 300)) throw new Error("Informe um número válido até " + (field.max || 300) + ".");
    return String(Number(num));
  }
  if (field.type === "signed") {
    if (!/^[+-]?\d+(?:[.,]\d{1,3})?$/.test(text)) throw new Error("Informe uma quantidade positiva ou negativa.");
    return numberLabel(text);
  }
  if (field.type === "number") {
    if (!/^\d+(?:[.,]\d{1,3})?$/.test(text) || Number(text.replace(",", ".")) <= 0) throw new Error("Informe uma quantidade maior que zero.");
    return numberLabel(text);
  }
  if (field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw new Error("Informe um e-mail válido ou digite pular.");
  if (field.type === "document" && !/^(?:\d{11}|[A-Z0-9]{12}\d{2})$/i.test(text.replace(/[.\/\s-]/g, ""))) throw new Error("Informe um CPF ou CNPJ no formato correto, ou digite pular.");
  if (!text || text.length > (field.key === "name" ? 200 : 2000)) throw new Error("Confira o tamanho da resposta.");
  return text;
}

export function showValue(field: Field, value: string | undefined) {
  if (!value) return "—";
  if (field.choices) return field.choices.find((choice) => choice.value === value)?.label || "—";
  if (field.type === "date") return dateLabel(value);
  if (field.type === "money") return money(cents(value) / 100);
  if (field.key === "count") return Number(value) === 1 ? "À vista" : value + " parcelas mensais";
  return value;
}

export function buildRows(draft: ChatDraft, org: Org, actorOptions: boolean): Partial<Row>[] {
  const { kind, row, values: v } = draft;
  const data = { ...(row?.data || {}) };
  const fields = chatFields(draft, [], org);
  for (const field of fields) {
    const key = field.key;
    if (["name", "status", "due", "amount", "mode", "count", "paid", "reminder", "settlement_date", "items"].includes(key) || key.startsWith("item_") || v[key] === undefined) continue;
    data[key] = field.type === "money" ? cents(v[key]) / 100 : field.type === "signed" ? Number(v[key].replace(",", ".")) : v[key];
  }
  let amount = cents(v.amount) / 100;
  if (documentKinds.includes(kind)) {
    if (v.terms === "" && !row) data.terms = org.settings.document_terms || "";
    if (Number(v.items) > 0) {
      data.items = Array.from({ length: Number(v.items) }, (_, i) => ({ name: v["item_" + i + "_name"], qty: Number(v["item_" + i + "_qty"].replace(",", ".")), price: cents(v["item_" + i + "_price"]) / 100 }));
      amount = total(data.items, data.discount || 0);
      if (amount < 0) throw new Error("O desconto não pode superar o valor dos itens. Digite corrigir desconto em reais.");
    } else { delete data.items; delete data.discount; }
  }
  const base = { ...(row ? { id: row.id, version: row.version } : {}), kind, name: v.name, status: v.status || modules[kind].statuses[0], amount, paid: 0, due_date: v.due || null, data };
  if (!finance(kind)) return [base];
  const due = v.due;
  if (!(amount > 0) || !due) throw new Error("Informe valor e vencimento antes de salvar.");
  const paymentCents = cents(v.paid);
  if (paymentCents > cents(v.amount)) throw new Error("O valor já pago ou recebido não pode superar o total.");
  const reminder = actorOptions ? v.reminder : undefined;
  if (reminder && reminder > due) throw new Error("Corrija a data do lembrete ou o vencimento antes de salvar.");
  const count = row || v.mode !== "installments" ? 1 : Number(v.count || 1);
  const payments = count > 1 ? installments(v.name, cents(v.amount), count, due) : [{ name: v.name, amount, due_date: due }];
  let unpaidRemainder = paymentCents;
  return payments.map((item, index) => {
    const paid = Math.min(Math.round(item.amount * 100), unpaidRemainder) / 100;
    unpaidRemainder -= Math.round(paid * 100);
    const metadata = { ...data };
    if (count > 1) Object.assign(metadata, { installment_group: draft.operation, installment: index + 1, installment_count: count });
    if (reminder !== undefined) {
      if (reminder) {
        const distance = Date.parse(due) - Date.parse(reminder);
        metadata.assistant_reminder_date = new Date(Date.parse(item.due_date) - distance).toISOString().slice(0, 10);
      } else delete metadata.assistant_reminder_date;
    }
    if (!row || paid !== row.paid || v.settlement_date) metadata.settlements = paid ? [{ amount: paid, date: v.settlement_date || localDate() }] : [];
    return { ...base, ...item, kind, paid, status: paid >= item.amount ? "paid" : paid > 0 ? "partial" : "pending", data: metadata };
  });
}
