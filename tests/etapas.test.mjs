// Testes do cronograma em etapas (lógica pura + armazenamento em arquivo).
//
// Uso: node --experimental-strip-types --test tests/etapas.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

process.env.ETAPAS_FILE = path.join(os.tmpdir(), `etapas-test-${process.pid}.json`);

const {
  normalizarPlano,
  proximoPasso,
  progresso,
  ritmo,
  aplicarAcao,
  lerPlano,
  salvarPlano,
  removerPlano,
} = await import("../src/lib/etapas.ts");

const plano = () =>
  normalizarPlano("ev1", {
    meta: "  Resumo de 5 páginas ",
    prazo: "2026-12-30",
    etapas: [
      { titulo: "Abrir o livro no capítulo 3", previsto: "2026-12-11" },
      { titulo: "Escrever três frases", previsto: "2026-12-12", minutos: 15 },
      { titulo: "Cobrar o João", quem: "delegado", responsavel: " João ", previsto: "2026-12-20" },
    ],
  });

test("normaliza: ids, defaults, trim e responsável só em delegado", () => {
  const p = plano();
  assert.equal(p.meta, "Resumo de 5 páginas");
  assert.equal(p.etapas.length, 3);
  assert.ok(p.etapas.every((e) => e.id && e.status === "pendente" && e.adiamentos === 0));
  assert.equal(p.etapas[2].responsavel, "João");
  assert.equal(p.etapas[0].responsavel, undefined);
});

test("rejeita entradas inválidas com mensagem clara", () => {
  const n = (etapas, extra = {}) => () => normalizarPlano("x", { etapas, ...extra });
  assert.throws(n([{ titulo: "  " }]), /título obrigatório/);
  assert.throws(n([{ titulo: "a", status: "feito" }]), /status inválido/);
  assert.throws(n([{ titulo: "a", previsto: "12/12" }]), /previsto/);
  assert.throws(n([{ titulo: "a", minutos: 0 }]), /minutos/);
  assert.throws(n([{ titulo: "a" }], { prazo: "amanhã" }), /prazo/);
  assert.throws(n([{ id: "k", titulo: "a" }, { id: "k", titulo: "b" }]), /id repetido/);
  assert.throws(() => normalizarPlano("x", { etapas: "não" }), /lista/);
});

test("próximo passo: em andamento tem prioridade, senão a 1ª pendente", () => {
  const p = plano();
  assert.equal(proximoPasso(p).titulo, "Abrir o livro no capítulo 3");
  p.etapas[1].status = "em_andamento";
  assert.equal(proximoPasso(p).titulo, "Escrever três frases");
  p.etapas.forEach((e) => (e.status = "concluida"));
  assert.equal(proximoPasso(p), null);
  assert.equal(proximoPasso(null), null);
});

test("progresso e texto", () => {
  const p = plano();
  p.etapas[0].status = "concluida";
  p.etapas[1].status = "pulada";
  const pr = progresso(p);
  assert.deepEqual([pr.total, pr.concluidas, pr.puladas], [3, 1, 1]);
  assert.equal(pr.texto, "1 de 3 etapas concluídas (1 pulada)");
});

test("ritmo compara etapas vencidas com as fechadas", () => {
  const p = plano();
  p.etapas[0].status = "concluida";
  assert.deepEqual(ritmo(p, "2026-12-13"), { esperado: 2, real: 1, atrasado: true });
  assert.deepEqual(ritmo(p, "2026-12-12"), { esperado: 1, real: 1, atrasado: false });
});

test("concluir, pular e iniciar não mutam o original", () => {
  const p = plano();
  const id = p.etapas[0].id;
  const { plano: p2 } = aplicarAcao(p, id, { tipo: "concluir" });
  assert.equal(p.etapas[0].status, "pendente");
  assert.equal(p2.etapas[0].status, "concluida");
  assert.ok(p2.etapas[0].concluidaEm);
  assert.equal(aplicarAcao(p, id, { tipo: "pular" }).plano.etapas[0].status, "pulada");
  assert.equal(aplicarAcao(p, id, { tipo: "iniciar" }).plano.etapas[0].status, "em_andamento");
  assert.throws(() => aplicarAcao(p, "nope", { tipo: "concluir" }), /não encontrada/);
});

test("segundo adiamento sugere dividir o passo", () => {
  let p = plano();
  const id = p.etapas[0].id;
  let r = aplicarAcao(p, id, { tipo: "adiar", novaData: "2026-12-14" });
  assert.equal(r.sugerirDividir, false);
  assert.equal(r.plano.etapas[0].previsto, "2026-12-14");
  r = aplicarAcao(r.plano, id, { tipo: "adiar" });
  assert.equal(r.plano.etapas[0].adiamentos, 2);
  assert.equal(r.sugerirDividir, true);
  assert.throws(() => aplicarAcao(p, id, { tipo: "adiar", novaData: "x" }), /novaData/);
});

test("arquivo: salva, lê e remove por evento", () => {
  assert.equal(lerPlano("ev1"), null);
  const p = plano();
  salvarPlano(p);
  salvarPlano({ ...p, eventoId: "ev2" });
  assert.equal(lerPlano("ev1").etapas.length, 3);
  removerPlano("ev1");
  assert.equal(lerPlano("ev1"), null);
  assert.ok(lerPlano("ev2"));
  removerPlano("ev2");
});
