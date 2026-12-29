# Verificação — Forja ao Vivo v1 (2026-12-29)

Ambiente: Node v24.22.1, npm 10.9.4. Tudo rodado localmente nesta máquina.

## Build

```
$ npm install   # dependências instaladas (fastify, @fastify/static, ws, tsx, typescript)
$ npm run build # tsc — sem erros
```

## Testes automatizados — 15/15 verdes

```
$ npm test
✔ total do pedido soma itens x quantidades (em centavos)
✔ pipeline avança uma etapa por vez, na ordem, até entregue
✔ avançar pedido inexistente falha
✔ cancelamento: exige motivo, só de novo/preparo, e sai do pipeline
✔ KPIs: faturamento ignora cancelados; ticket e preparo médio conferem
✔ seed de demonstração: ~12 pedidos espalhados pelo pipeline
✔ série de pedidos/min tem 30 baldes e conta os pedidos recentes
✔ gerador aleatório monta pedido válido do cardápio
✔ GET /api/health responde ok com service forja-live
✔ GET /api/state devolve snapshot completo
✔ WS: snapshot inicial chega ao conectar
✔ WS: avanço de um cliente chega como broadcast no outro
✔ WS: new_order cria pedido e transmite para todos
✔ WS: cancelamento sem motivo é recusado só para quem pediu
✔ WS: presença reflete conexões (kpis.conectados >= 2 com 2 clientes)
ℹ tests 15 · pass 15 · fail 0
```

## Fluxo ao vivo contra o servidor real (build `dist/`, porta 3210, SIMULATOR=off)

Script com **2 clientes WebSocket** simultâneos (A age, B só escuta):

```
HEALTH: {"ok":true,"service":"forja-live","clients":0,"simulator":false}
HOME: 200 html ok
SNAPSHOT A: pedidos no pipeline = 11 | kpis = {"pedidosHoje":12,
  "faturamentoCents":71100,"ticketMedioCents":6464,
  "tempoMedioPreparoMin":7.7,"conectados":1,"emPreparo":3,"aguardando":3}
SNAPSHOT A: por status = {"entregue":3,"saiu":2,"preparo":3,"novo":3}
BROADCAST B: pedido #1049 avançado por A chegou em B como preparo
BROADCAST B: evento = "Pedido #1049 entrou em preparo"
BROADCAST B: novo pedido simulado = #1053 total R$ = 52.00 | itens = 2
BROADCAST B: cancelamento do pedido #1053 => cancelado
STATE: cancelados no histórico = 2 | eventos no feed = 8 | série 30 baldes = 30
HEALTH pós-desconexão: {"ok":true,"service":"forja-live","clients":0,"simulator":false}
VERIFICAÇÃO OK
```

Leitura: o seed entrega 12 pedidos no dia (11 no pipeline + 1 cancelado),
faturamento de R$ 711,00, ticket médio de R$ 64,64 e preparo médio de
7,7 min — coerentes com as regras documentadas no README.

## Gerador automático (SIMULATOR ligado, porta 3211)

```
SIMULADOR: pedido automático #1053 após 9.4s | total R$ 98.00
```

Pedido criado sozinho dentro da janela de 8–20s e transmitido por broadcast.

## Página

- `GET /` → 200 com o painel; **nenhuma** referência externa no HTML
  (0 ocorrências de CDN/http externo — arquivo autossuficiente).
- JavaScript embutido extraído e conferido com `node --check` → sintaxe OK.
- Dockerfile criado no mesmo padrão do Atende IA, mas **não exercitado**
  (não há Docker neste ambiente) — o caminho equivalente
  (`npm run build` + `node dist/server.js` respeitando `PORT`) foi o
  testado acima.
