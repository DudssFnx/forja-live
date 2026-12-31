// Forja ao Vivo — servidor Fastify + WebSocket (ws).
//
// Rotas:
//   GET /api/health  -> { ok, service: "forja-live", clients }
//   GET /api/state   -> snapshot completo (pedidos, eventos, KPIs, série)
//   GET /ws          -> WebSocket: snapshot ao conectar; cliente pede
//                       {type:"advance"|"cancel"|"new_order"}; servidor
//                       valida na store e faz broadcast para TODAS as telas.
//
// Gerador automático de pedidos: a cada 8–20s (aleatório) entra um pedido
// novo. Desligar com SIMULATOR=off (testes usam a opção `simulator:false`).

import Fastify, { FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import { WebSocketServer, WebSocket } from "ws";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { OrderStore } from "./orders.js";
import { MENU, menuById } from "./menu.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface BuildOptions {
  simulator?: boolean; // default: env SIMULATOR !== "off"
  seed?: boolean; // default: true
  logger?: boolean;
}

export interface BuiltApp {
  app: FastifyInstance;
  store: OrderStore;
  clientsCount: () => number;
}

export function buildApp(opts: BuildOptions = {}): BuiltApp {
  const simulator =
    opts.simulator ?? (process.env.SIMULATOR ?? "on").toLowerCase() !== "off";
  const store = new OrderStore(() => new Date(), opts.seed ?? true);

  const app = Fastify({ logger: opts.logger ?? false });

  app.register(fastifyStatic, {
    root: path.join(__dirname, "..", "public"),
    prefix: "/",
  });

  const clients = new Set<WebSocket>();
  const clientsCount = () => clients.size;

  function send(ws: WebSocket, payload: unknown): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
  }

  function broadcast(payload: unknown): void {
    const msg = JSON.stringify(payload);
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(msg);
    }
  }

  function broadcastKpis(): void {
    broadcast({ type: "kpis", kpis: store.kpis(clientsCount()) });
  }

  function broadcastPresence(): void {
    broadcast({ type: "presence", clients: clientsCount() });
    broadcastKpis();
  }

  /** Limpeza do quadro: avisa as telas dos pedidos que saíram. */
  function runPrune(): void {
    const { removed, event } = store.prune();
    if (!removed.length) return;
    broadcast({ type: "order_removed", orderIds: removed.map((o) => o.id) });
    if (event) broadcast({ type: "event", event });
    broadcastKpis();
  }

  // ------------------------------------------------------------ HTTP

  app.get("/api/health", async () => ({
    ok: true,
    service: "forja-live",
    clients: clientsCount(),
    simulator,
  }));

  app.get("/api/state", async () => store.snapshot(clientsCount()));

  app.get("/api/menu", async () => ({
    items: MENU.map((m) => ({
      id: m.id,
      name: m.name,
      priceCents: m.priceCents,
      category: m.category,
    })),
  }));

  // ------------------------------------------------------------ WebSocket

  const wss = new WebSocketServer({ noServer: true });

  app.server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws) => {
    clients.add(ws);
    send(ws, { type: "snapshot", ...store.snapshot(clientsCount()) });
    broadcastPresence();

    ws.on("message", (raw) => {
      let msg: { type?: string; orderId?: number; reason?: string };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        send(ws, { type: "error", error: "json_invalido" });
        return;
      }

      if (msg.type === "advance") {
        const r = store.advance(Number(msg.orderId));
        if (!r.ok) {
          send(ws, { type: "error", error: r.error, orderId: msg.orderId });
          return;
        }
        broadcast({ type: "order_updated", order: r.order });
        broadcast({ type: "event", event: r.event });
        broadcastKpis();
        runPrune();
        return;
      }

      if (msg.type === "cancel") {
        const r = store.cancel(Number(msg.orderId), String(msg.reason ?? ""));
        if (!r.ok) {
          send(ws, { type: "error", error: r.error, orderId: msg.orderId });
          return;
        }
        broadcast({ type: "order_updated", order: r.order });
        broadcast({ type: "event", event: r.event });
        broadcastKpis();
        runPrune();
        return;
      }

      if (msg.type === "new_order") {
        const { order, event } = store.createRandomOrder();
        broadcast({ type: "order_created", order });
        broadcast({ type: "event", event });
        broadcastKpis();
        runPrune();
        return;
      }

      if (msg.type === "create_order") {
        // Pedido manual: o servidor monta as linhas pelo SEU cardápio —
        // preço que vier do cliente é ignorado.
        const m = msg as {
          customer?: string;
          origin?: string;
          lines?: { itemId?: string; qty?: number }[];
        };
        const customer = String(m.customer ?? "").trim().slice(0, 40);
        if (!customer) {
          send(ws, { type: "error", error: "cliente_obrigatorio" });
          return;
        }
        const origin = (["app", "whatsapp", "balcao"] as const).includes(
          m.origin as "app",
        )
          ? (m.origin as "app" | "whatsapp" | "balcao")
          : "balcao";
        const rawLines = Array.isArray(m.lines) ? m.lines.slice(0, 12) : [];
        const lines = [];
        for (const l of rawLines) {
          const item = menuById.get(String(l?.itemId ?? ""));
          const qty = Math.floor(Number(l?.qty ?? 0));
          if (!item || qty < 1 || qty > 20) {
            send(ws, { type: "error", error: "item_invalido" });
            return;
          }
          lines.push({
            itemId: item.id,
            name: item.name,
            qty,
            unitPriceCents: item.priceCents,
          });
        }
        if (!lines.length) {
          send(ws, { type: "error", error: "pedido_vazio" });
          return;
        }
        const { order, event } = store.createOrder(lines, origin, customer);
        broadcast({ type: "order_created", order });
        broadcast({ type: "event", event });
        broadcastKpis();
        runPrune();
        return;
      }

      send(ws, { type: "error", error: "tipo_desconhecido" });
    });

    const drop = () => {
      if (clients.delete(ws)) broadcastPresence();
    };
    ws.on("close", drop);
    ws.on("error", drop);
  });

  // ------------------------------------------------------------ simulador

  let simTimer: NodeJS.Timeout | undefined;
  let stopped = false;

  function scheduleSim(): void {
    if (!simulator || stopped) return;
    const delay = 8_000 + Math.random() * 12_000; // 8–20s
    simTimer = setTimeout(() => {
      const { order, event } = store.createRandomOrder();
      broadcast({ type: "order_created", order });
      broadcast({ type: "event", event });
      // Equipe simulada: sem ninguém clicando, o quadro precisa andar
      // sozinho — senão vira um mural de pedidos "Novo" parados.
      const advances = 1 + (Math.random() < 0.5 ? 1 : 0);
      for (let i = 0; i < advances; i++) {
        const adv = store.advanceRandom();
        if (adv) {
          broadcast({ type: "order_updated", order: adv.order });
          broadcast({ type: "event", event: adv.event });
        }
      }
      broadcastKpis();
      runPrune();
      scheduleSim();
    }, delay);
    simTimer.unref?.();
  }

  // Limpeza periódica (TTL dos entregues/antigos vale mesmo sem ação nova)
  const pruneTimer = setInterval(runPrune, 30_000);
  pruneTimer.unref?.();

  app.addHook("onClose", async () => {
    stopped = true;
    if (simTimer) clearTimeout(simTimer);
    clearInterval(pruneTimer);
    for (const ws of clients) ws.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });

  scheduleSim();

  return { app, store, clientsCount };
}

// ------------------------------------------------------------ main

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const port = Number(process.env.PORT ?? 3000);
  const { app } = buildApp({ logger: true });
  app
    .listen({ port, host: "0.0.0.0" })
    .then(() => {
      console.log(`Forja ao Vivo rodando em http://localhost:${port}`);
    })
    .catch((err) => {
      app.log.error(err);
      process.exit(1);
    });
}
