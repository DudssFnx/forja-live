import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import type { AddressInfo } from "node:net";
import { buildApp, type BuiltApp } from "../src/server.js";

// Integração WebSocket: servidor real em porta efêmera, 2 clientes ws.
// Um avança um pedido; o outro precisa receber o broadcast.

let built: BuiltApp;
let baseUrl: string;
let wsUrl: string;

before(async () => {
  built = buildApp({ simulator: false, seed: true });
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const addr = built.app.server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
});

after(async () => {
  await built.app.close();
});

function connectClient(): Promise<{ ws: WebSocket; messages: any[]; waitFor: (pred: (m: any) => boolean, timeoutMs?: number) => Promise<any> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const messages: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    ws.on("message", (data) => {
      const msg = JSON.parse(data.toString());
      messages.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(msg)) {
          waiters[i].resolve(msg);
          waiters.splice(i, 1);
        }
      }
    });
    ws.on("error", reject);
    ws.on("open", () => {
      resolve({
        ws,
        messages,
        waitFor: (pred, timeoutMs = 4000) => {
          const existing = messages.find(pred);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error("timeout esperando mensagem WS")), timeoutMs);
            waiters.push({ pred, resolve: (m) => { clearTimeout(timer); res(m); } });
          });
        },
      });
    });
  });
}

test("GET /api/health responde ok com service forja-live", async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, "forja-live");
  assert.equal(typeof body.clients, "number");
});

test("GET /api/state devolve snapshot completo", async () => {
  const res = await fetch(`${baseUrl}/api/state`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.orders));
  assert.ok(body.orders.length >= 10);
  assert.ok(body.kpis.pedidosHoje >= 10);
  assert.equal(body.series.counts.length, 30);
});

test("WS: snapshot inicial chega ao conectar", async () => {
  const c = await connectClient();
  const snap = await c.waitFor((m) => m.type === "snapshot");
  assert.ok(Array.isArray(snap.orders));
  assert.ok(snap.orders.some((o: any) => o.status === "novo"));
  assert.ok(snap.kpis);
  c.ws.close();
});

test("WS: avanço de um cliente chega como broadcast no outro", async () => {
  const a = await connectClient();
  const b = await connectClient();
  const snapA = await a.waitFor((m) => m.type === "snapshot");
  await b.waitFor((m) => m.type === "snapshot");

  const alvo = snapA.orders.find((o: any) => o.status === "novo");
  assert.ok(alvo, "seed precisa ter pedido novo");

  // limpa o buffer do B para só enxergar o que vier depois do avanço
  b.messages.length = 0;
  a.ws.send(JSON.stringify({ type: "advance", orderId: alvo.id }));

  const upd = await b.waitFor((m) => m.type === "order_updated" && m.order.id === alvo.id);
  assert.equal(upd.order.status, "preparo");
  const ev = await b.waitFor((m) => m.type === "event" && m.event.orderId === alvo.id);
  assert.match(ev.event.text, /entrou em preparo/);
  const kpis = await b.waitFor((m) => m.type === "kpis");
  assert.equal(typeof kpis.kpis.faturamentoCents, "number");

  a.ws.close();
  b.ws.close();
});

test("WS: new_order cria pedido e transmite para todos", async () => {
  const a = await connectClient();
  const b = await connectClient();
  await a.waitFor((m) => m.type === "snapshot");
  await b.waitFor((m) => m.type === "snapshot");
  b.messages.length = 0;

  a.ws.send(JSON.stringify({ type: "new_order" }));
  const created = await b.waitFor((m) => m.type === "order_created");
  assert.equal(created.order.status, "novo");
  assert.ok(created.order.totalCents > 0);

  a.ws.close();
  b.ws.close();
});

test("WS: cancelamento sem motivo é recusado só para quem pediu", async () => {
  const a = await connectClient();
  const b = await connectClient();
  const snapA = await a.waitFor((m) => m.type === "snapshot");
  await b.waitFor((m) => m.type === "snapshot");
  const alvo = snapA.orders.find((o: any) => o.status === "novo");
  b.messages.length = 0;

  a.ws.send(JSON.stringify({ type: "cancel", orderId: alvo.id, reason: "" }));
  const err = await a.waitFor((m) => m.type === "error");
  assert.equal(err.error, "motivo_obrigatorio");

  // B não recebe order_updated desse pedido
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(b.messages.some((m) => m.type === "order_updated" && m.order.id === alvo.id), false);

  a.ws.close();
  b.ws.close();
});

test("GET /api/menu devolve o cardápio com preços do servidor", async () => {
  const res = await fetch(`${baseUrl}/api/menu`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.items) && body.items.length >= 10);
  assert.ok(body.items.every((i: any) => i.id && i.name && i.priceCents > 0));
});

test("WS: create_order monta pedido manual com preço do servidor", async () => {
  const a = await connectClient();
  const b = await connectClient();
  await a.waitFor((m) => m.type === "snapshot");
  await b.waitFor((m) => m.type === "snapshot");
  b.messages.length = 0;

  a.ws.send(JSON.stringify({
    type: "create_order",
    customer: "Teste Manual",
    origin: "balcao",
    lines: [{ itemId: "forja-classico", qty: 2 }, { itemId: "refri-lata", qty: 1 }],
  }));
  const created = await b.waitFor((m) => m.type === "order_created");
  assert.equal(created.order.customer, "Teste Manual");
  assert.equal(created.order.origin, "balcao");
  assert.equal(created.order.totalCents, 2 * 3200 + 700);
  a.ws.close();
  b.ws.close();
});

test("WS: create_order recusa vazio e item desconhecido", async () => {
  const a = await connectClient();
  await a.waitFor((m) => m.type === "snapshot");
  a.ws.send(JSON.stringify({ type: "create_order", customer: "X", origin: "app", lines: [] }));
  const e1 = await a.waitFor((m) => m.type === "error");
  assert.equal(e1.error, "pedido_vazio");
  a.ws.send(JSON.stringify({
    type: "create_order", customer: "X", origin: "app",
    lines: [{ itemId: "nao-existe", qty: 1 }],
  }));
  const e2 = await a.waitFor((m) => m.type === "error" && m.error === "item_invalido");
  assert.equal(e2.error, "item_invalido");
  a.ws.close();
});

test("WS: presença reflete conexões (kpis.conectados >= 2 com 2 clientes)", async () => {
  const a = await connectClient();
  const b = await connectClient();
  await a.waitFor((m) => m.type === "snapshot");
  const pres = await b.waitFor((m) => m.type === "presence" && m.clients >= 2, 4000).catch(() => null);
  assert.ok(pres, "esperava evento de presença com >= 2 clientes");
  a.ws.close();
  b.ws.close();
});
