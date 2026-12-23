// Testes da API da secretária (Fase 1).
//
// Sobe o Next dev server com um FLOW_API_TOKEN de teste e exercita cada
// endpoint: token ausente, token inválido, filtros e paginação.
//
// Uso: npm run test:secretaria
// Requer o token do Google disponível (mesmo token-store do app).

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const PORT = Number(process.env.FLOW_TEST_PORT ?? 3111);
const BASE = `http://localhost:${PORT}`;
const TOKEN = "token-de-teste-da-secretaria";
const WRITE_TOKEN = "token-de-teste-da-escrita";

let server;

function startServer() {
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      FLOW_API_TOKEN: TOKEN,
      FLOW_API_WRITE_TOKEN: WRITE_TOKEN,
      FLOW_TEST_SERVER: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

async function waitForServer(timeoutMs = 120_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {
      // ainda subindo
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Servidor não subiu a tempo");
}

async function api(path, { token, method = "GET", body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let parsed = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

/**
 * Apaga um evento direto na API do Google.
 *
 * A API da secretária não tem rota de delete (por decisão de projeto), mas o
 * teste cria evento de verdade — então limpa direto pelo Google, usando o
 * mesmo token que o app usa.
 */
async function apagarNoGoogle(eventId, calendarId) {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const arquivo = path.join(process.cwd(), ".token-store.json");
  if (!fs.existsSync(arquivo)) return;
  const { accessToken } = JSON.parse(fs.readFileSync(arquivo, "utf-8"));
  await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    { method: "DELETE", headers: { Authorization: `Bearer ${accessToken}` } }
  ).catch(() => {});
}

before(async () => {
  server = startServer();
  await waitForServer();
});

after(() => {
  if (server && !server.killed) server.kill("SIGTERM");
});

const ENDPOINTS = [
  "/api/secretaria/agendas",
  "/api/secretaria/eventos",
  "/api/secretaria/eventos/proximos?minutos=60",
  "/api/secretaria/eventos/em-aberto?dias_parado=7",
  "/api/secretaria/eventos/por-responsavel?pessoa=teste",
];

test("sem token responde 401 em todos os endpoints", async () => {
  for (const path of ENDPOINTS) {
    const { status, body } = await api(path);
    assert.equal(status, 401, `${path} deveria responder 401 sem token`);
    assert.ok(body?.erro, `${path} deveria explicar o erro`);
  }
});

test("token inválido responde 401", async () => {
  const { status } = await api("/api/secretaria/eventos", { token: "token-errado" });
  assert.equal(status, 401);
});

test("header sem Bearer responde 401", async () => {
  const res = await fetch(`${BASE}/api/secretaria/eventos`, {
    headers: { Authorization: TOKEN },
  });
  assert.equal(res.status, 401);
});

test("GET /agendas lista as agendas", async () => {
  const { status, body } = await api("/api/secretaria/agendas", { token: TOKEN });
  assert.equal(status, 200);
  assert.ok(Array.isArray(body.agendas), "deveria devolver a lista de agendas");
  for (const agenda of body.agendas) {
    assert.ok(agenda.id, "agenda sem id");
    assert.ok(agenda.nome, "agenda sem nome");
  }
});

test("GET /eventos devolve dados e paginação", async () => {
  const { status, body } = await api("/api/secretaria/eventos", { token: TOKEN });
  assert.equal(status, 200);
  assert.ok(Array.isArray(body.dados), "deveria devolver o array de eventos");
  assert.equal(typeof body.paginacao.total, "number");
  assert.equal(typeof body.paginacao.limite, "number");
  assert.equal(typeof body.paginacao.offset, "number");
});

test("evento tem os campos do contrato", async () => {
  const { status, body } = await api("/api/secretaria/eventos?limite=50", { token: TOKEN });
  assert.equal(status, 200);
  if (body.dados.length === 0) return; // agenda vazia — contrato verificado nos outros testes
  const evento = body.dados[0];
  for (const campo of [
    "id",
    "titulo",
    "agenda",
    "inicio",
    "fim",
    "status",
    "dias_em_aberto",
    "convidados",
  ]) {
    assert.ok(campo in evento, `evento sem o campo ${campo}`);
  }
  assert.ok(["aberto", "concluido", "cancelado", "recusado"].includes(evento.status));
});

test("evento expõe local e link_virtual separados", async () => {
  const { status, body } = await api("/api/secretaria/eventos?limite=50", { token: TOKEN });
  assert.equal(status, 200);
  if (body.dados.length === 0) return; // agenda vazia
  for (const evento of body.dados) {
    // `local` é o endereço físico; o link de videoconferência é `link_virtual`.
    // Um não pode vazar pro outro.
    if (evento.local) assert.ok(!/^https?:\/\//.test(evento.local), "local recebeu um link");
    if (evento.link_virtual) assert.match(evento.link_virtual, /^https?:\/\//);
  }
});

test("filtro por agenda só devolve eventos daquela agenda", async () => {
  const { body: agendasBody } = await api("/api/secretaria/agendas", { token: TOKEN });
  const agenda = agendasBody.agendas?.[0];
  if (!agenda) return;

  const { status, body } = await api(
    `/api/secretaria/eventos?agenda=${encodeURIComponent(agenda.nome)}&limite=100`,
    { token: TOKEN }
  );
  assert.equal(status, 200);
  for (const evento of body.dados) {
    assert.equal(evento.agenda_id, agenda.id, `evento de outra agenda: ${evento.agenda}`);
  }
});

test("filtro por status funciona", async () => {
  const { status, body } = await api(
    "/api/secretaria/eventos?status=concluido&de=2026-01-01&ate=2026-12-31&limite=50",
    { token: TOKEN }
  );
  assert.equal(status, 200);
  for (const evento of body.dados) {
    assert.equal(evento.status, "concluido");
  }
});

test("janela maior que o limite responde 400", async () => {
  const { status } = await api(
    "/api/secretaria/eventos?de=2000-01-01&ate=2100-01-01",
    { token: TOKEN }
  );
  assert.equal(status, 400);
});

test("datas inválidas respondem 400", async () => {
  const { status } = await api("/api/secretaria/eventos?de=ontem", { token: TOKEN });
  assert.equal(status, 400);
});

test("de posterior a ate responde 400", async () => {
  const { status } = await api(
    "/api/secretaria/eventos?de=2026-05-10&ate=2026-05-01",
    { token: TOKEN }
  );
  assert.equal(status, 400);
});

test("GET /eventos/proximos devolve janela", async () => {
  const { status, body } = await api("/api/secretaria/eventos/proximos?minutos=120", { token: TOKEN });
  assert.equal(status, 200);
  assert.ok(Array.isArray(body.dados));
  const agora = Date.now();
  for (const evento of body.dados) {
    const inicio = new Date(evento.inicio).getTime();
    assert.ok(inicio >= agora - 60_000, `evento já começou: ${evento.titulo}`);
    assert.ok(inicio <= agora + 120 * 60_000, `evento fora da janela: ${evento.titulo}`);
  }
});

test("minutos inválido responde 400", async () => {
  const { status } = await api("/api/secretaria/eventos/proximos?minutos=abc", { token: TOKEN });
  assert.equal(status, 400);
});

test("GET /eventos/em-aberto devolve pendências", async () => {
  const { status, body } = await api(
    "/api/secretaria/eventos/em-aberto?dias_parado=7",
    { token: TOKEN }
  );
  assert.equal(status, 200);
  assert.ok(Array.isArray(body.dados));
  for (const evento of body.dados) {
    assert.notEqual(evento.status, "concluido");
    assert.notEqual(evento.status, "cancelado");
  }
});

test("dias_parado inválido responde 400", async () => {
  const { status } = await api("/api/secretaria/eventos/em-aberto?dias_parado=-5", { token: TOKEN });
  assert.equal(status, 400);
});

test("GET /eventos/por-responsavel exige o parâmetro pessoa", async () => {
  const { status } = await api("/api/secretaria/eventos/por-responsavel", { token: TOKEN });
  assert.equal(status, 400);
});

test("GET /eventos/por-responsavel filtra por nome", async () => {
  const { status, body } = await api(
    "/api/secretaria/eventos/por-responsavel?pessoa=fulano",
    { token: TOKEN }
  );
  assert.equal(status, 200);
  assert.ok(Array.isArray(body.dados));
});

test("feriados ficam de fora por padrão", async () => {
  const { body } = await api(
    "/api/secretaria/eventos?de=2026-01-01&ate=2026-12-31&limite=250",
    { token: TOKEN }
  );
  for (const evento of body.dados) {
    assert.ok(
      !/feriado/i.test(evento.agenda),
      `feriado na lista: ${evento.titulo} (${evento.agenda})`
    );
  }
});

test("feriados voltam com incluir_feriados=true", async () => {
  const janela = "de=2026-01-01&ate=2026-12-31&limite=500";
  const { body: sem } = await api(`/api/secretaria/eventos?${janela}`, { token: TOKEN });
  const { body: com } = await api(`/api/secretaria/eventos?${janela}&incluir_feriados=true`, {
    token: TOKEN,
  });
  assert.ok(
    com.paginacao.total > sem.paginacao.total,
    `com incluir_feriados=true deveria trazer mais evento (${com.paginacao.total} vs ${sem.paginacao.total})`
  );
  assert.ok(
    com.dados.some((e) => /feriado/i.test(e.agenda)),
    "a lista com feriados deveria conter um evento de feriado"
  );
});

test("GET /eventos/{id} devolve 404 pra id inexistente", async () => {
  const { status } = await api("/api/secretaria/eventos/nao-existe-esse-id", { token: TOKEN });
  assert.equal(status, 404);
});

test("GET /eventos/{id} devolve o evento quando existe", async () => {
  const { body: lista } = await api(
    "/api/secretaria/eventos?de=2026-01-01&ate=2026-12-31&limite=1",
    { token: TOKEN }
  );
  const evento = lista.dados?.[0];
  if (!evento) return;

  const { status, body } = await api(`/api/secretaria/eventos/${evento.id}`, { token: TOKEN });
  assert.equal(status, 200);
  assert.equal(body.evento.id, evento.id);
});

// ───────────────────────────── Escrita (Fase 4) ─────────────────────────────
// Aqui só cobrimos o portão de permissão e a validação — os testes não
// gravam nada na agenda real. A gravação em si foi verificada à mão.

test("POST /eventos com token de leitura responde 401", async () => {
  const { status, body } = await api("/api/secretaria/eventos", {
    token: TOKEN,
    method: "POST",
    body: { titulo: "não deve criar", data: "2026-12-01" },
  });
  assert.equal(status, 401);
  assert.match(body.erro, /escrita/i);
});

test("POST /eventos sem token responde 401", async () => {
  const { status } = await api("/api/secretaria/eventos", {
    method: "POST",
    body: { titulo: "não deve criar", data: "2026-12-01" },
  });
  assert.equal(status, 401);
});

test("POST /eventos com token de escrita valida o payload", async () => {
  const { status, body } = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { data: "2026-12-01" },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /titulo/i);
});

test("POST /eventos com token de escrita recusa data inválida", async () => {
  const { status, body } = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "não deve criar", data: "01/12/2026" },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /YYYY-MM-DD/);
});

test("PATCH /eventos/{id} com token de leitura responde 401", async () => {
  const { status, body } = await api("/api/secretaria/eventos/qualquer-id", {
    token: TOKEN,
    method: "PATCH",
    body: { titulo: "não deve mudar" },
  });
  assert.equal(status, 401);
  assert.match(body.erro, /escrita/i);
});

// ─────────────────── Marcas: delegável (D) e importante ───────────────────
// D, O e E são um slot só — como no controle segmentado do popover. Pedir
// `categoria` e `delegavel: true` juntos é erro, não sobrescrita silenciosa.

test("POST /eventos recusa categoria e delegavel juntos", async () => {
  const { status, body } = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: {
      titulo: "não deve criar",
      data: "2026-12-01",
      categoria: "operacional",
      delegavel: true,
    },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /exclusivos/i);
});

test("POST /eventos recusa delegavel que não é booleano", async () => {
  const { status, body } = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "não deve criar", data: "2026-12-01", delegavel: "sim" },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /booleano/i);
});

test("PATCH /eventos/{id} recusa categoria e delegavel juntos", async () => {
  const { status, body } = await api("/api/secretaria/eventos/qualquer-id", {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { categoria: "operacional", delegavel: true },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /exclusivos/i);
});

test("PATCH /eventos/{id} recusa importante que não é booleano", async () => {
  const { status, body } = await api("/api/secretaria/eventos/qualquer-id", {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { importante: "sim" },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /booleano/i);
});

test("POST /eventos recusa categoria desconhecida", async () => {
  const { status, body } = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "não deve criar", data: "2026-12-01", categoria: "urgente" },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /categoria/i);
});

// ─────────────────────── Recorrência e duração (validação) ───────────────────────

test("POST /eventos recusa duração inválida", async () => {
  const { status, body } = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "não deve criar", data: "2026-12-01", horaInicio: "09:00", duracao_minutos: -5 },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /duracao/i);
});

test("POST /eventos recusa frequência desconhecida", async () => {
  const { status, body } = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "não deve criar", data: "2026-12-01", recorrencia: { frequencia: "horaria" } },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /frequencia/i);
});

test("POST /eventos recusa ate e vezes juntos", async () => {
  const { status, body } = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: {
      titulo: "não deve criar",
      data: "2026-12-01",
      recorrencia: { frequencia: "diaria", ate: "2026-12-10", vezes: 3 },
    },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /exclusivos/i);
});

test("POST /eventos recusa dias_semana fora da frequência semanal", async () => {
  const { status, body } = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: {
      titulo: "não deve criar",
      data: "2026-12-01",
      recorrencia: { frequencia: "mensal", dias_semana: ["seg"] },
    },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /semanal/i);
});

test("PATCH /eventos/{id} recusa duração com horaFim", async () => {
  const { status, body } = await api("/api/secretaria/eventos/qualquer-id", {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { duracao_minutos: 30, horaFim: "10:00" },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /duracao/i);
});

test("PATCH /eventos/{id} recusa recorrencia e remover_recorrencia juntos", async () => {
  const { status, body } = await api("/api/secretaria/eventos/qualquer-id", {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { recorrencia: { frequencia: "diaria" }, remover_recorrencia: true },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /exclusivos/i);
});

// ─────────────────────── Local e movimentação de agenda ───────────────────────

test("PATCH /eventos/{id} recusa agenda de destino inexistente", async () => {
  const { body: lista } = await api("/api/secretaria/eventos?limite=1", { token: TOKEN });
  const evento = lista.dados?.[0];
  if (!evento) return; // agenda vazia

  const { status, body } = await api(`/api/secretaria/eventos/${encodeURIComponent(evento.id)}`, {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { agendaDestino: "agenda-que-nao-existe-xyz" },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /agenda/i);
});

test("PATCH /eventos/{id} aceita snake_case em agenda_destino", async () => {
  const { body: lista } = await api("/api/secretaria/eventos?limite=1", { token: TOKEN });
  const evento = lista.dados?.[0];
  if (!evento) return; // agenda vazia

  const { status, body } = await api(`/api/secretaria/eventos/${encodeURIComponent(evento.id)}`, {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { agenda_destino: "agenda-que-nao-existe-xyz" },
  });
  // snake_case é normalizado pra camelCase. Se não fosse, o campo seria
  // ignorado em silêncio e a resposta seria 200 (nada gravado).
  assert.equal(status, 400, "agenda_destino não foi normalizado");
  assert.match(body.erro, /agenda/i);
});

test("POST /eventos com local cria o evento com o local", async () => {
  const { status, body } = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: {
      titulo: "teste de local",
      data: "2026-12-15",
      horaInicio: "10:00",
      horaFim: "11:00",
      local: "Rua de Teste, 123 — Sala 4",
    },
  });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.evento.local, "Rua de Teste, 123 — Sala 4");
  assert.equal(body.evento.link_virtual, undefined);
  await apagarNoGoogle(body.evento.id, body.evento.agenda_id);
});

// ---------------------------------------------------------------------------
// Conversão entre dia inteiro e horário fixo.
//
// O Google recusa PATCH que troca o formato do evento ("Invalid start time."),
// então a conversão tem que passar por PUT — o `updateEvent` detecta a troca
// e reescreve o evento inteiro. Estes testes travam esse comportamento.
// ---------------------------------------------------------------------------

test("evento de dia inteiro vira horário fixo com horaInicio", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "teste de conversão", data: "2026-12-15" },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  assert.equal(criado.body.evento.dia_inteiro, true);
  await apagarNoGoogle(criado.body.evento.id, criado.body.evento.agenda_id);

  const conv = await api(`/api/secretaria/eventos/${encodeURIComponent(criado.body.evento.id)}`, {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { horaInicio: "09:00" },
  });
  assert.equal(conv.status, 200, JSON.stringify(conv.body));
  assert.equal(conv.body.evento.dia_inteiro, false);
  // A data não pode escorregar pro dia anterior (drift de UTC).
  assert.equal(conv.body.evento.dia, "2026-12-15", JSON.stringify(conv.body.evento));
  assert.equal(conv.body.evento.inicio, "2026-12-15T09:00:00-03:00", JSON.stringify(conv.body.evento));
  await apagarNoGoogle(conv.body.evento.id, conv.body.evento.agenda_id);
});

test("evento de horário fixo vira dia inteiro com diaInteiro", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "teste de conversão inversa", data: "2026-12-15", horaInicio: "10:00", horaFim: "11:00" },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  assert.equal(criado.body.evento.dia_inteiro, false);
  await apagarNoGoogle(criado.body.evento.id, criado.body.evento.agenda_id);

  const conv = await api(`/api/secretaria/eventos/${encodeURIComponent(criado.body.evento.id)}`, {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { diaInteiro: true },
  });
  assert.equal(conv.status, 200, JSON.stringify(conv.body));
  assert.equal(conv.body.evento.dia_inteiro, true);
  assert.equal(conv.body.evento.dia, "2026-12-15", JSON.stringify(conv.body.evento));
  // Fim exclusivo: o Google conta o dia inteiro até o dia seguinte.
  assert.equal(conv.body.evento.fim, "2026-12-16", JSON.stringify(conv.body.evento));
  await apagarNoGoogle(conv.body.evento.id, conv.body.evento.agenda_id);
});

test("conversão preserva título, descrição e local", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: {
      titulo: "teste de conversão com campos",
      data: "2026-12-15",
      descricao: "descrição original",
      local: "Rua de Teste, 123 — Sala 4",
    },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  await apagarNoGoogle(criado.body.evento.id, criado.body.evento.agenda_id);

  const conv = await api(`/api/secretaria/eventos/${encodeURIComponent(criado.body.evento.id)}`, {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { horaInicio: "09:00" },
  });
  assert.equal(conv.status, 200, JSON.stringify(conv.body));
  assert.equal(conv.body.evento.titulo, "teste de conversão com campos");
  assert.equal(conv.body.evento.descricao, "descrição original");
  assert.equal(conv.body.evento.local, "Rua de Teste, 123 — Sala 4");
  await apagarNoGoogle(conv.body.evento.id, conv.body.evento.agenda_id);
});

test("diaInteiro false sem horaInicio responde 400", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "teste de conversão inválida", data: "2026-12-15" },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  await apagarNoGoogle(criado.body.evento.id, criado.body.evento.agenda_id);

  const conv = await api(`/api/secretaria/eventos/${encodeURIComponent(criado.body.evento.id)}`, {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { diaInteiro: false },
  });
  assert.equal(conv.status, 400, JSON.stringify(conv.body));
  await apagarNoGoogle(criado.body.evento.id, criado.body.evento.agenda_id);
});

test("conversão de recorrente com escopo esta", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: {
      titulo: "teste de recorrente",
      data: "2026-12-15",
      recorrencia: ["RRULE:FREQ=WEEKLY;COUNT=3"],
    },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  assert.equal(criado.body.evento.dia_inteiro, true);
  await apagarNoGoogle(criado.body.evento.id, criado.body.evento.agenda_id);

  const conv = await api(`/api/secretaria/eventos/${encodeURIComponent(criado.body.evento.id)}`, {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { horaInicio: "09:00", escopo: "esta" },
  });
  assert.equal(conv.status, 200, JSON.stringify(conv.body));
  assert.equal(conv.body.evento.dia_inteiro, false);
  assert.equal(conv.body.evento.dia, "2026-12-15", JSON.stringify(conv.body.evento));
  await apagarNoGoogle(conv.body.evento.id, conv.body.evento.agenda_id);
});

test("conversão de recorrente com escopo todas", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: {
      titulo: "teste de recorrente todas",
      data: "2026-12-15",
      recorrencia: ["RRULE:FREQ=WEEKLY;COUNT=3"],
    },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  await apagarNoGoogle(criado.body.evento.id, criado.body.evento.agenda_id);

  const conv = await api(`/api/secretaria/eventos/${encodeURIComponent(criado.body.evento.id)}`, {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { horaInicio: "09:00", escopo: "todas" },
  });
  assert.equal(conv.status, 200, JSON.stringify(conv.body));
  assert.equal(conv.body.evento.dia_inteiro, false);
  assert.equal(conv.body.evento.dia, "2026-12-15", JSON.stringify(conv.body.evento));
  await apagarNoGoogle(conv.body.evento.id, conv.body.evento.agenda_id);
});

test("PATCH aceita snake_case em dia_inteiro", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "teste snake case", data: "2026-12-15", horaInicio: "10:00", horaFim: "11:00" },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  await apagarNoGoogle(criado.body.evento.id, criado.body.evento.agenda_id);

  const conv = await api(`/api/secretaria/eventos/${encodeURIComponent(criado.body.evento.id)}`, {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { dia_inteiro: true },
  });
  assert.equal(conv.status, 200, JSON.stringify(conv.body));
  assert.equal(conv.body.evento.dia_inteiro, true);
  await apagarNoGoogle(conv.body.evento.id, conv.body.evento.agenda_id);
});

test("diaInteiro true com horaInicio responde 400", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "teste de exclusividade", data: "2026-12-15" },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  await apagarNoGoogle(criado.body.evento.id, criado.body.evento.agenda_id);

  const conv = await api(`/api/secretaria/eventos/${encodeURIComponent(criado.body.evento.id)}`, {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { diaInteiro: true, horaInicio: "09:00" },
  });
  assert.equal(conv.status, 400, JSON.stringify(conv.body));
  await apagarNoGoogle(criado.body.evento.id, criado.body.evento.agenda_id);
});

// ─────────────────────── Recorrência e duração (Google real) ───────────────────────

test("cria série semanal com duração e depois muda a duração", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: {
      titulo: "teste recorrência + duração",
      data: "2026-12-15",
      hora_inicio: "21:00",
      duracao_minutos: 90,
      recorrencia: { frequencia: "semanal", dias_semana: ["ter"], vezes: 3 },
    },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  const ev = criado.body.evento;
  try {
    assert.equal(ev.recorrente, true);
    assert.equal((new Date(ev.fim) - new Date(ev.inicio)) / 60000, 90);

    const alt = await api(`/api/secretaria/eventos/${encodeURIComponent(ev.id)}`, {
      token: WRITE_TOKEN,
      method: "PATCH",
      body: { duracao_minutos: 30, escopo: "todas" },
    });
    assert.equal(alt.status, 200, JSON.stringify(alt.body));
    assert.equal((new Date(alt.body.evento.fim) - new Date(alt.body.evento.inicio)) / 60000, 30);
  } finally {
    await apagarNoGoogle(ev.id, ev.agenda_id);
  }
});

test("mudar só a hora mantém a duração original", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "teste duração preservada", data: "2026-12-16", hora_inicio: "09:00", hora_fim: "09:45" },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  const ev = criado.body.evento;
  try {
    const alt = await api(`/api/secretaria/eventos/${encodeURIComponent(ev.id)}`, {
      token: WRITE_TOKEN,
      method: "PATCH",
      body: { hora_inicio: "14:00" },
    });
    assert.equal(alt.status, 200, JSON.stringify(alt.body));
    assert.equal((new Date(alt.body.evento.fim) - new Date(alt.body.evento.inicio)) / 60000, 45);
  } finally {
    await apagarNoGoogle(ev.id, ev.agenda_id);
  }
});

test("evento avulso vira recorrente pelo PATCH", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "teste vira recorrente", data: "2026-12-17", hora_inicio: "10:00" },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  const ev = criado.body.evento;
  assert.equal(ev.recorrente, false);
  try {
    const alt = await api(`/api/secretaria/eventos/${encodeURIComponent(ev.id)}`, {
      token: WRITE_TOKEN,
      method: "PATCH",
      body: { recorrencia: { frequencia: "diaria", ate: "2026-12-19" } },
    });
    assert.equal(alt.status, 200, JSON.stringify(alt.body));
    assert.equal(alt.body.evento.recorrente, true);
  } finally {
    await apagarNoGoogle(ev.id, ev.agenda_id);
  }
});

// ─────────────────────── 360 do MCP: validação (sem gravar) ───────────────────────

test("PATCH recusa convidados junto com adicionar_convidados", async () => {
  const { status, body } = await api("/api/secretaria/eventos/qualquer-id", {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { convidados: ["a@x.com"], adicionar_convidados: ["b@x.com"] },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /convidados/i);
});

test("PATCH recusa convidado que não é e-mail", async () => {
  const { status, body } = await api("/api/secretaria/eventos/qualquer-id", {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { adicionar_convidados: ["André"] },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /e-mail/i);
});

test("PATCH recusa acao desconhecida", async () => {
  const { status } = await api("/api/secretaria/eventos/qualquer-id", {
    token: WRITE_TOKEN,
    method: "PATCH",
    body: { acao: "arquivar" },
  });
  assert.equal(status, 400);
});

test("DELETE exige token de escrita", async () => {
  const { status } = await api("/api/secretaria/eventos/qualquer-id", { token: TOKEN, method: "DELETE" });
  assert.equal(status, 401);
});

test("POST rsvp recusa resposta desconhecida", async () => {
  const { status, body } = await api("/api/secretaria/eventos/qualquer-id/rsvp", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { resposta: "sim" },
  });
  assert.equal(status, 400);
  assert.match(body.erro, /resposta/i);
});

test("GET estatisticas recusa ano inválido", async () => {
  const { status } = await api("/api/secretaria/estatisticas?ano=1999", { token: TOKEN });
  assert.equal(status, 400);
});

// ─────────────────────── 360 do MCP: leitura (Google real) ───────────────────────

test("GET estatisticas devolve o resumo do ano", async () => {
  const { status, body } = await api("/api/secretaria/estatisticas", { token: TOKEN });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(typeof body.taxa, "number");
  assert.equal(body.por_mes.length, 12);
  assert.equal(body.pilares_semana.length, 4);
});

test("GET cobranca agrupa por pessoa", async () => {
  const { status, body } = await api("/api/secretaria/cobranca", { token: TOKEN });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(typeof body.total_atrasadas, "number");
  assert.ok(Array.isArray(body.pessoas));
});

test("GET contatos devolve responsáveis e convidados", async () => {
  const { status, body } = await api("/api/secretaria/contatos", { token: TOKEN });
  assert.equal(status, 200, JSON.stringify(body));
  assert.ok(Array.isArray(body.responsaveis));
  assert.ok(Array.isArray(body.convidados_frequentes));
});

test("GET convites devolve a lista", async () => {
  const { status, body } = await api("/api/secretaria/convites", { token: TOKEN });
  assert.equal(status, 200, JSON.stringify(body));
  assert.ok(Array.isArray(body.convites));
});

// ─────────────────────── 360 do MCP: escrita (Google real) ───────────────────────

test("cria com etapas, acha pela busca, apaga pela API", async () => {
  const titulo = "zzteste busca etapas flow";
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: {
      titulo,
      data: "2026-12-18",
      hora_inicio: "11:00",
      etapas: { meta: "testar", etapas: [{ titulo: "Abrir o arquivo" }, { titulo: "Revisar" }] },
    },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  const ev = criado.body.evento;
  try {
    assert.equal(ev.proximo_passo, "Abrir o arquivo");

    const busca = await api(`/api/secretaria/eventos?busca=${encodeURIComponent("ZZTESTE etapas")}&de=2026-12-18&ate=2026-12-18`, {
      token: TOKEN,
    });
    assert.equal(busca.status, 200);
    assert.ok(busca.body.dados.some((e) => e.id === ev.id), "busca não achou o evento");

    const detalhe = await api(`/api/secretaria/eventos/${encodeURIComponent(ev.id)}`, { token: TOKEN });
    assert.equal(detalhe.body.evento.progresso_etapas, "0 de 2 etapas concluídas");

    const apagado = await api(`/api/secretaria/eventos/${encodeURIComponent(ev.id)}`, { token: WRITE_TOKEN, method: "DELETE" });
    assert.equal(apagado.status, 200, JSON.stringify(apagado.body));
    const depois = await api(`/api/secretaria/eventos/${encodeURIComponent(ev.id)}`, { token: TOKEN });
    assert.ok(depois.status === 404 || depois.body?.evento?.status === "cancelado", `ainda existe: ${depois.status}`);
  } finally {
    await apagarNoGoogle(ev.id, ev.agenda_id);
  }
});

test("adiciona e remove convidado, conclui e reabre", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: { titulo: "teste convidados e reabrir", data: "2026-12-19", hora_inicio: "10:00" },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  const ev = criado.body.evento;
  const url = `/api/secretaria/eventos/${encodeURIComponent(ev.id)}`;
  try {
    let r = await api(url, { token: WRITE_TOKEN, method: "PATCH", body: { adicionar_convidados: ["teste.flow@example.com", "outro.flow@example.com"] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let d = await api(url, { token: TOKEN });
    assert.deepEqual(d.body.evento.convidados_detalhe.map((c) => c.email).sort(), ["outro.flow@example.com", "teste.flow@example.com"]);

    r = await api(url, { token: WRITE_TOKEN, method: "PATCH", body: { remover_convidados: ["outro.flow@example.com"] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    d = await api(url, { token: TOKEN });
    assert.deepEqual(d.body.evento.convidados_detalhe.map((c) => c.email), ["teste.flow@example.com"]);

    r = await api(url, { token: WRITE_TOKEN, method: "PATCH", body: { acao: "concluir" } });
    assert.equal(r.body.evento.status, "concluido");
    r = await api(url, { token: WRITE_TOKEN, method: "PATCH", body: { acao: "reabrir" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.evento.status, "aberto");
  } finally {
    await apagarNoGoogle(ev.id, ev.agenda_id);
  }
});

test("editar 'seguintes' numa série com COUNT mantém só as ocorrências que faltam", async () => {
  const criado = await api("/api/secretaria/eventos", {
    token: WRITE_TOKEN,
    method: "POST",
    body: {
      titulo: "zzteste count seguintes",
      data: "2027-01-04",
      hora_inicio: "08:00",
      recorrencia: { frequencia: "diaria", vezes: 4 },
    },
  });
  assert.equal(criado.status, 200, JSON.stringify(criado.body));
  const ev = criado.body.evento;
  let novaSerie;
  try {
    const lista = await api("/api/secretaria/eventos?busca=zzteste%20count&de=2027-01-04&ate=2027-01-10", { token: TOKEN });
    const ocorrencias = lista.body.dados.filter((e) => e.titulo === "zzteste count seguintes");
    assert.equal(ocorrencias.length, 4);
    const terceira = ocorrencias.find((e) => e.dia === "2027-01-06");

    const r = await api(`/api/secretaria/eventos/${encodeURIComponent(terceira.id)}`, {
      token: WRITE_TOKEN,
      method: "PATCH",
      body: { titulo: "zzteste count seguintes B", escopo: "seguintes" },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    novaSerie = r.body.evento;

    const d = await api(`/api/secretaria/eventos/${encodeURIComponent(novaSerie.id)}`, { token: TOKEN });
    assert.ok(d.body.evento.regra_recorrencia.some((l) => /COUNT=2\b/.test(l)), JSON.stringify(d.body.evento.regra_recorrencia));
  } finally {
    await apagarNoGoogle(ev.id, ev.agenda_id);
    if (novaSerie) await apagarNoGoogle(novaSerie.id, novaSerie.agenda_id);
  }
});
