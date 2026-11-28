// Testes da formatação de data do evento (lógica pura).
//
// A data de um evento de DIA INTEIRO é literal ("2026-12-15"), não um
// instante. Passar por `new Date()` entende como meia-noite UTC — em São
// Paulo são 21h do dia ANTERIOR, e o evento aparecia na data errada.
//
// Uso: node --experimental-strip-types --test tests/event-date.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { formatarDataDoEvento, toLocalDatetimeInput } from "../src/components/calendar/eventDate.ts";

const DIA_INTEIRO = "2026-12-15";       // data literal, como o Google devolve
const COM_HORARIO = "2026-12-15T12:00:00-03:00";

test("dia inteiro mostra o dia certo (não o anterior)", () => {
  assert.match(formatarDataDoEvento(DIA_INTEIRO, true), /15 de dezembro/);
});

test("evento com horário mostra o dia certo", () => {
  assert.match(formatarDataDoEvento(COM_HORARIO, false), /15 de dezembro/);
});

test("input de dia inteiro fica no dia certo, à meia-noite", () => {
  assert.equal(toLocalDatetimeInput(DIA_INTEIRO, true), "2026-12-15T00:00");
});

test("input de evento com horário preserva a hora local", () => {
  assert.equal(toLocalDatetimeInput(COM_HORARIO, false), "2026-12-15T12:00");
});

test("data vazia não quebra a formatação", () => {
  assert.equal(formatarDataDoEvento("", true), "");
  assert.equal(formatarDataDoEvento("", false), "");
  assert.equal(toLocalDatetimeInput("", true), "");
  assert.equal(toLocalDatetimeInput("", false), "");
});

test("a virada de ano não escorrega o dia", () => {
  assert.match(formatarDataDoEvento("2027-01-01", true), /1 de janeiro/);
  assert.equal(toLocalDatetimeInput("2027-01-01", true), "2027-01-01T00:00");
});

test("o dia da semana acompanha a data literal", () => {
  // 2026-12-15 é uma terça. A data errada (14/12) cairia na segunda.
  assert.match(formatarDataDoEvento(DIA_INTEIRO, true), /terça/i);
});
