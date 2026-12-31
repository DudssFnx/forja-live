import { test } from "node:test";
import assert from "node:assert/strict";
import { OrderStore } from "../src/orders.js";
import { menuById } from "../src/menu.js";

// Relógio controlável para testes determinísticos.
function clock(start = new Date(2026, 11, 30, 19, 0, 0)) {
  let t = start.getTime();
  return {
    now: () => new Date(t),
    advanceMin: (m: number) => { t += m * 60_000; },
  };
}

const line = (itemId: string, qty = 1) => {
  const item = menuById.get(itemId)!;
  return { itemId, name: item.name, qty, unitPriceCents: item.priceCents };
};

test("total do pedido soma itens x quantidades (em centavos)", () => {
  const c = clock();
  const s = new OrderStore(c.now, false);
  const { order } = s.createOrder(
    [line("forja-classico", 2), line("refri-lata", 2), line("cheddar-extra", 1)],
    "app",
    "Teste",
  );
  // 2x3200 + 2x700 + 1x500 = 8300
  assert.equal(order.totalCents, 8300);
  assert.equal(order.status, "novo");
});

test("pipeline avança uma etapa por vez, na ordem, até entregue", () => {
  const c = clock();
  const s = new OrderStore(c.now, false);
  const { order } = s.createOrder([line("smash-duplo")], "app", "Teste");

  let r = s.advance(order.id);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.order.status, "preparo");

  r = s.advance(order.id);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.order.status, "saiu");

  r = s.advance(order.id);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.order.status, "entregue");

  // Entregue não tem próxima etapa
  r = s.advance(order.id);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "sem_proxima_etapa");

  // Histórico registra as 4 etapas
  assert.deepEqual(
    order.history.map((h) => h.status),
    ["novo", "preparo", "saiu", "entregue"],
  );
});

test("avançar pedido inexistente falha", () => {
  const s = new OrderStore(clock().now, false);
  const r = s.advance(99999);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "pedido_nao_encontrado");
});

test("cancelamento: exige motivo, só de novo/preparo, e sai do pipeline", () => {
  const c = clock();
  const s = new OrderStore(c.now, false);

  const a = s.createOrder([line("bacon-brasa")], "app", "A").order;
  // sem motivo
  let r = s.cancel(a.id, "   ");
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "motivo_obrigatorio");
  // com motivo, de "novo"
  r = s.cancel(a.id, "Cliente desistiu");
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.order.status, "cancelado");
  // cancelado não avança
  r = s.advance(a.id);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "pedido_cancelado");

  // de "preparo" pode
  const b = s.createOrder([line("bacon-brasa")], "app", "B").order;
  s.advance(b.id);
  r = s.cancel(b.id, "Faltou ingrediente");
  assert.equal(r.ok, true);

  // de "saiu" NÃO pode
  const d = s.createOrder([line("bacon-brasa")], "app", "D").order;
  s.advance(d.id);
  s.advance(d.id);
  r = s.cancel(d.id, "tarde demais");
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "cancelamento_nao_permitido");

  // snapshot: cancelados fora do pipeline, presentes na lista de cancelados
  const snap = s.snapshot(0);
  assert.equal(snap.orders.some((o) => o.id === a.id), false);
  assert.equal(snap.cancelled.some((o) => o.id === a.id), true);
});

test("KPIs: faturamento ignora cancelados; ticket e preparo médio conferem", () => {
  const c = clock();
  const s = new OrderStore(c.now, false);

  // Pedido 1: R$ 46, preparo de 10 min, entregue
  const p1 = s.createOrder([line("bacon-brasa"), line("ovo-caipira")], "app", "P1").order;
  s.advance(p1.id); // preparo (t0)
  c.advanceMin(10);
  s.advance(p1.id); // saiu (t+10)
  s.advance(p1.id); // entregue

  // Pedido 2: R$ 32, fica em preparo (conta no faturamento)
  const p2 = s.createOrder([line("forja-classico")], "app", "P2").order;
  s.advance(p2.id);

  // Pedido 3: R$ 38, cancelado (fora do faturamento e do ticket)
  const p3 = s.createOrder([line("smash-duplo")], "app", "P3").order;
  s.cancel(p3.id, "desistiu");

  const k = s.kpis(2);
  assert.equal(k.pedidosHoje, 3); // inclui o cancelado (demanda)
  assert.equal(k.faturamentoCents, 4600 + 3200); // sem o cancelado
  assert.equal(k.ticketMedioCents, (4600 + 3200) / 2);
  assert.equal(k.tempoMedioPreparoMin, 10);
  assert.equal(k.conectados, 2);
  assert.equal(k.emPreparo, 1);
});

test("seed de demonstração: ~12 pedidos espalhados pelo pipeline", () => {
  const s = new OrderStore(() => new Date(), true);
  const all = s.list();
  assert.equal(all.length, 12);
  const by = (st: string) => all.filter((o) => o.status === st).length;
  assert.equal(by("entregue"), 3);
  assert.equal(by("saiu"), 2);
  assert.equal(by("preparo"), 3);
  assert.equal(by("novo"), 3);
  assert.equal(by("cancelado"), 1);
  const k = s.kpis(1);
  assert.equal(k.tempoMedioPreparoMin, 7.7); // (8+7+8)/3
  assert.ok(k.faturamentoCents > 0);
});

test("série de pedidos/min tem 30 baldes e conta os pedidos recentes", () => {
  const c = clock();
  const s = new OrderStore(c.now, false);
  s.createOrder([line("agua")], "app", "X");
  s.createOrder([line("agua")], "app", "Y");
  const { counts, labels } = s.series();
  assert.equal(counts.length, 30);
  assert.equal(labels.length, 30);
  assert.equal(counts[29], 2); // minuto atual
  assert.equal(counts.reduce((a, b) => a + b, 0), 2);
});

test("prune: entregue sai do quadro 10 min após a entrega; KPIs do dia não caem", () => {
  const c = clock();
  const s = new OrderStore(c.now, false);
  const p = s.createOrder([line("bacon-brasa"), line("ovo-caipira")], "app", "P").order;
  s.advance(p.id); s.advance(p.id); s.advance(p.id); // entregue
  const antes = s.kpis(0);
  assert.equal(s.prune().removed.length, 0); // recém-entregue fica
  c.advanceMin(11);
  const r = s.prune();
  assert.equal(r.removed.length, 1);
  assert.equal(r.removed[0].id, p.id);
  assert.ok(r.event && /Limpeza automática/.test(r.event.text));
  assert.equal(s.get(p.id), undefined);
  const depois = s.kpis(0);
  assert.equal(depois.pedidosHoje, antes.pedidosHoje);
  assert.equal(depois.faturamentoCents, antes.faturamentoCents);
  assert.equal(depois.tempoMedioPreparoMin, antes.tempoMedioPreparoMin);
});

test("prune: pedido parado some com 45 min; teto do quadro é 36 e o mais novo nunca sai", () => {
  const c = clock();
  const s = new OrderStore(c.now, false);
  const velho = s.createOrder([line("agua")], "app", "Velho").order;
  c.advanceMin(46);
  const novo = s.createOrder([line("agua")], "app", "Novo").order;
  const r = s.prune();
  assert.ok(r.removed.some((o) => o.id === velho.id));
  assert.equal(s.get(novo.id)?.customer, "Novo");

  const s2 = new OrderStore(clock().now, false);
  let ultimo = 0;
  for (let i = 0; i < 40; i++) ultimo = s2.createOrder([line("agua")], "app", `C${i}`).order.id;
  s2.prune();
  const board = s2.list().filter((o) => o.status !== "cancelado");
  assert.ok(board.length <= 36, `quadro com ${board.length}`);
  assert.ok(board.some((o) => o.id === ultimo), "o pedido mais novo precisa ficar");
});

test("KPIs: canceladosHoje conta cancelamentos e sobrevive ao prune", () => {
  const c = clock();
  const s = new OrderStore(c.now, false);
  const { order } = s.createOrder([line("forja-classico")], "app", "Vai cancelar");
  assert.equal(s.kpis(0).canceladosHoje, 0);
  const r = s.cancel(order.id, "Cliente desistiu");
  assert.equal(r.ok, true);
  assert.equal(s.kpis(0).canceladosHoje, 1);
  c.advanceMin(120);
  s.prune();
  assert.equal(s.kpis(0).canceladosHoje, 1);
});

test("equipe simulada: advanceRandom respeita os 15s na etapa e avança o resto", () => {
  const c = clock();
  const store = new OrderStore(c.now, false);
  const lines = [
    { itemId: "forja-classico", name: "Forja Clássico", qty: 1, unitPriceCents: 3200 },
  ];
  const { order } = store.createOrder(lines, "app", "Recém-chegado");
  // acabou de entrar: novo demais para a equipe simulada mexer
  assert.equal(store.advanceRandom(() => 0), null);
  c.advanceMin(1);
  const adv = store.advanceRandom(() => 0);
  assert.ok(adv);
  assert.equal(adv.order.id, order.id);
  assert.equal(adv.order.status, "preparo");
});

test("gerador aleatório monta pedido válido do cardápio", () => {
  const s = new OrderStore(clock().now, false);
  // rng determinístico (LCG) para o teste não ser flaky
  let seed = 42;
  const rng = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let i = 0; i < 25; i++) {
    const { order } = s.createRandomOrder(rng);
    assert.ok(order.lines.length >= 1);
    assert.ok(order.lines.some((l) => menuById.get(l.itemId)?.category === "burger"));
    const total = order.lines.reduce((sum, l) => sum + l.qty * l.unitPriceCents, 0);
    assert.equal(order.totalCents, total);
    for (const l of order.lines) assert.equal(l.unitPriceCents, menuById.get(l.itemId)!.priceCents);
  }
});
