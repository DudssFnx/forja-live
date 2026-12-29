FROM node:22-alpine

WORKDIR /app

# Dependências primeiro (cache de camada)
COPY package.json package-lock.json ./
RUN npm ci

# Código e build TypeScript
COPY tsconfig.json ./
COPY src ./src
COPY public ./public
RUN npm run build && npm prune --omit=dev

ENV NODE_ENV=production

# O provedor injeta a PORT; o server.ts lê process.env.PORT (padrão 3000)
EXPOSE 3000
CMD ["node", "dist/server.js"]
