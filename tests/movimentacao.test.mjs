// Testes da estratégia de movimentação entre agendas (lógica pura).
//
// Uso: node --experimental-strip-types --test tests/movimentacao.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { decidirEstrategiaMovimentacao } from "../src/lib/movimentacao.ts";

test("evento simples sempre vai por move direto", () => {
  for (const escopo of ["esta", "seguintes", "todas"]) {
    assert.equal(
      decidirEstrategiaMovimentacao({ ehRecorrente: false, ehOcorrencia: false, escopo }),
      "mover"
    );
  }
});

test("escopo 'todas' move a série inteira, pelo mestre", () => {
  assert.equal(
    decidirEstrategiaMovimentacao({ ehRecorrente: true, ehOcorrencia: true, escopo: "todas" }),
    "mover-serie"
  );
  // A série em si (id do mestre, sem recurringEventId) também vai inteira.
  assert.equal(
    decidirEstrategiaMovimentacao({ ehRecorrente: true, ehOcorrencia: false, escopo: "todas" }),
    "mover-serie"
  );
});

test("escopo 'esta' numa série copia a ocorrência e apaga da origem", () => {
  assert.equal(
    decidirEstrategiaMovimentacao({ ehRecorrente: true, ehOcorrencia: true, escopo: "esta" }),
    "copiar-e-apagar"
  );
});

test("escopo 'seguintes' divide a série quando o id é de ocorrência", () => {
  assert.equal(
    decidirEstrategiaMovimentacao({ ehRecorrente: true, ehOcorrencia: true, escopo: "seguintes" }),
    "dividir-serie"
  );
});

test("escopo 'seguintes' no id da própria série move a série inteira", () => {
  // Não há como dividir a série a partir do mestre: ele *é* a série.
  assert.equal(
    decidirEstrategiaMovimentacao({
      ehRecorrente: true,
      ehOcorrencia: false,
      ehMestre: true,
      escopo: "seguintes",
    }),
    "mover-serie"
  );
});

test("id da própria série move a série inteira em qualquer escopo", () => {
  // O mestre não aponta pra uma ocorrência específica — "esta" e "seguintes"
  // não têm como ser aplicados a partir dele.
  for (const escopo of ["esta", "seguintes", "todas"]) {
    assert.equal(
      decidirEstrategiaMovimentacao({
        ehRecorrente: true,
        ehOcorrencia: false,
        ehMestre: true,
        escopo,
      }),
      "mover-serie"
    );
  }
});
