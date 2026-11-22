// Testes das chaves de acesso da API e do MCP (src/lib/api-keys.ts).
//
// Módulo puro (só fs/crypto): roda direto no Node, sem subir o app. O arquivo
// de estado vai pra um diretório temporário.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flow-keys-"));
process.env.API_KEYS_FILE = path.join(dir, "keys.json");
process.env.FLOW_API_TOKEN = "env-leitura-teste";
process.env.FLOW_API_WRITE_TOKEN = "env-escrita-teste";

let keys;

before(async () => {
  keys = await import("../src/lib/api-keys.ts");
});

after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("as chaves de ambiente já aparecem vinculadas, sem expor o valor", () => {
  const lista = keys.listarChaves();
  const leitura = lista.find((c) => c.id === "env-leitura");
  const escrita = lista.find((c) => c.id === "env-escrita");
  assert.ok(leitura && escrita);
  assert.equal(leitura.origem, "env");
  assert.equal(leitura.permissao, "leitura");
  assert.equal(escrita.permissao, "escrita");
  assert.equal(leitura.agendas, null);
  assert.equal(leitura.final, "este");
  assert.ok(!JSON.stringify(lista).includes("env-leitura-teste"));
});

test("chave de ambiente autentica com a permissão certa", () => {
  const r = keys.autenticarChave("env-escrita-teste");
  assert.equal(r.ok, true);
  assert.equal(r.principal.permissao, "escrita");
  assert.equal(r.principal.agendas, null);
  assert.equal(keys.autenticarChave("errada").ok, false);
  assert.equal(keys.autenticarChave("").ok, false);
});

test("chave gerada: valor aparece uma vez e só o hash é gravado", () => {
  const { chave, valor } = keys.criarChave({
    nome: "Yasmim",
    permissao: "leitura",
    agendas: ["felipe@x.com"],
  });
  assert.match(valor, /^flw_/);
  assert.equal(chave.origem, "painel");
  assert.deepEqual(chave.agendas, ["felipe@x.com"]);

  const bruto = fs.readFileSync(process.env.API_KEYS_FILE, "utf-8");
  assert.ok(!bruto.includes(valor), "o valor não pode ir pro arquivo");

  const r = keys.autenticarChave(valor);
  assert.equal(r.ok, true);
  assert.equal(r.principal.nome, "Yasmim");
  assert.deepEqual(r.principal.agendas, ["felipe@x.com"]);
});

test("pausar bloqueia; reativar libera", () => {
  const { chave, valor } = keys.criarChave({ nome: "n8n", permissao: "escrita" });
  keys.atualizarChave(chave.id, { ativa: false });
  const pausada = keys.autenticarChave(valor);
  assert.equal(pausada.ok, false);
  assert.equal(pausada.motivo, "pausada");
  keys.atualizarChave(chave.id, { ativa: true });
  assert.equal(keys.autenticarChave(valor).ok, true);
});

test("restringir agendas de uma chave de ambiente vale na autenticação", () => {
  keys.atualizarChave("env-leitura", { agendas: ["ti@cf.com"] });
  const r = keys.autenticarChave("env-leitura-teste");
  assert.deepEqual(r.principal.agendas, ["ti@cf.com"]);
  keys.atualizarChave("env-leitura", { agendas: null });
  assert.equal(keys.autenticarChave("env-leitura-teste").principal.agendas, null);
});

test("pausar chave de ambiente a bloqueia, mas ela não pode ser apagada", () => {
  keys.atualizarChave("env-escrita", { ativa: false });
  assert.equal(keys.autenticarChave("env-escrita-teste").motivo, "pausada");
  keys.atualizarChave("env-escrita", { ativa: true });
  assert.throws(() => keys.excluirChave("env-escrita"), /ambiente/);
  assert.throws(() => keys.rotacionarChave("env-leitura"), /ambiente/);
});

test("gerar novo valor invalida o antigo", () => {
  const { chave, valor } = keys.criarChave({ nome: "rotativa", permissao: "leitura" });
  const novo = keys.rotacionarChave(chave.id);
  assert.notEqual(novo.valor, valor);
  assert.equal(keys.autenticarChave(valor).ok, false);
  assert.equal(keys.autenticarChave(novo.valor).ok, true);
});

test("apagar remove de vez", () => {
  const { chave, valor } = keys.criarChave({ nome: "descartável", permissao: "leitura" });
  keys.excluirChave(chave.id);
  assert.equal(keys.autenticarChave(valor).ok, false);
  assert.equal(keys.listarChaves().some((c) => c.id === chave.id), false);
});

test("validação: nome, permissão e agendas vazias são recusados", () => {
  assert.throws(() => keys.criarChave({ nome: " ", permissao: "leitura" }), /nome/i);
  assert.throws(() => keys.criarChave({ nome: "x", permissao: "admin" }), /permissao/);
  assert.throws(() => keys.criarChave({ nome: "x", permissao: "leitura", agendas: [] }), /ao menos uma agenda/);
  assert.throws(() => keys.atualizarChave("inexistente", { nome: "y" }), /não encontrada/);
});

test("registrarUso grava o último uso (no máximo uma vez por minuto)", () => {
  keys.registrarUso("env-leitura");
  const antes = keys.listarChaves().find((c) => c.id === "env-leitura").ultimoUso;
  assert.ok(antes);
  keys.registrarUso("env-leitura");
  const depois = keys.listarChaves().find((c) => c.id === "env-leitura").ultimoUso;
  assert.equal(depois, antes);
});
