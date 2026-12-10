# Зависимостей нет — образ содержит только Node.js и код «НЕБОСВОД».
FROM node:22-alpine

WORKDIR /app
COPY . .

RUN mkdir -p data && chown -R node:node /app
USER node

ENV PORT=8000
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8000/ >/dev/null || exit 1

CMD ["node", "server.js"]
