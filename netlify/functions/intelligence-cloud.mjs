import { body, checked, limit, member, result, wrap } from "../lib/core.mjs";

const actions = new Set(["create", "view", "edit", "archive"]);
const records = new Set(["client", "supplier", "quote", "proposal", "contract", "order", "income", "expense", "product", "ticket"]);
const finance = new Set(["receivables", "payables", "overdue", "cash", "collections", "upcoming"]);
// Forward only known navigation vocabulary. Never send names, values or customer records.
const vocabulary = new Set((
  "abrir acesso adicionar agendar agenda alterar altere apagar arquivar arquive atualizar atualize baixar boleto boletos caixa " +
  "cadastra cadastrar cadastrados cadastradas cadastro cadastros cadastre cliente clientes cobranca cobrancas consultar consulte conta contas " +
  "contrato contratos criar crie credito dados deletar despesa despesas editar edite encerrar entrada entradas estoque excluir " +
  "exiba exibir fornecedor fornecedores gerar gere gravar incluir lancamento lancamentos lancar lance listar liste mudar mude mostrar " +
  "mostre novo nova orcamento orcamentos ordem ordens os pagar pagamento pagamentos parcelar parcela parcelas pendente pendentes " +
  "proximo proximos semana vencimento vencimentos total saldo analisar analise balanco faturamento faturou faturei vendi vendido vendas lucro lucros custos saldo liquidado paguei gastei recebi recebido recebidas compromissos preparar prepare produto produtos profissional proposta propostas quero quanto receber recebimentos receita receitas registrar " +
  "registre relatorio relatorios remover resultado saida saidas salvar servico servicos suporte chamado chamados trocar corrija corrigir vence vencem vencendo atrasado atrasados atrasada atrasadas inadimplente inadimplentes vencidas vencidos ver visualizar"
).split(" "));

export default wrap(async (req) => {
  if (req.method !== "POST") return result({}, 405);
  const account = process.env.MDFLUX_CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.MDFLUX_CLOUDFLARE_AI_TOKEN;
  if (process.env.MDFLUX_CLOUD_AI !== "true" || !/^[a-f0-9]{32}$/i.test(account || "") || !token) {
    return result({ error: "IA indisponível. Use os botões do assistente." }, 503);
  }
  const { org, message } = await body(req);
  if (typeof org !== "string" || !/^[0-9a-f-]{36}$/i.test(org) || typeof message !== "string" || !message.trim() || message.length > 300) {
    return result({ error: "Pedido inválido." }, 400);
  }
  const { d, user } = await member(req, org);
  if (!(await checked(d.rpc("entitled", { o: org })))) throw new Error("403");
  const tokens = message.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().match(/[a-z]+/g) || [];
  const keywords = tokens.filter((word) => vocabulary.has(word)).slice(0, 32).join(" ");
  if (!keywords) return result({ action: null });
  await limit(d, "intelligence-cloud-user:" + user.id, 8, 60);
  await limit(d, "intelligence-cloud-global", 80, 86400);

  try {
    const response = await fetch("https://api.cloudflare.com/client/v4/accounts/" + account + "/ai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        model: "@cf/google/gemma-4-26b-a4b-it",
        messages: [{ role: "system", content: [
          "Classifique a intenção de navegação em português no MD Flux. Você recebe palavras-chave e não executa ações.",
          "Responda em uma linha, só no formato ação:tipo. Ações: create (cadastrar), view (listar/consultar), edit (editar), archive (arquivar/excluir).",
          "Tipos: client cliente, supplier fornecedor, quote orçamento, proposal proposta, contract contrato, order OS, income entrada/receita/conta a receber, expense saída/despesa/boleto/conta a pagar, product produto/serviço, ticket chamado.",
          "Para consultas de valores ou totais, use finance:receivables, finance:payables, finance:overdue ou finance:cash. Para próximos vencimentos use finance:upcoming. Para preparar cobranças use finance:collections.",
          "Se o pedido for ambíguo, use none. Não acrescente texto, nomes ou pontuação além dos dois-pontos."
        ].join(" ") }, { role: "user", content: keywords }],
        max_completion_tokens: 32,
        chat_template_kwargs: { enable_thinking: false },
        stream: false,
      }),
    });
    if (!response.ok) {
      console.warn("Classificação de intenção indisponível", response.status);
      return result({ error: "IA indisponível. Use os botões do assistente." }, 503);
    }
    const payload = await response.json();
    const output = payload.result ?? payload;
    const raw = output.choices?.[0]?.message?.content ?? output.response;
    const content = Array.isArray(raw) ? raw.filter((part) => part?.type === "text").map((part) => part.text).join("") : raw;
    const match = typeof content === "string" && /^([a-z]+):([a-z]+)$/.exec(content.trim().toLowerCase());
    if (!match) return result({ action: null });
    const [, action, kind] = match;
    return result((actions.has(action) && records.has(kind)) || (action === "finance" && finance.has(kind)) ? { action, kind } : { action: null });
  } catch (error) {
    console.warn("Falha na classificação de intenção", error?.name);
    return result({ error: "IA indisponível. Use os botões do assistente." }, 503);
  }
});
