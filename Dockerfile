FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY . .
ENV NODE_ENV=production
EXPOSE 3000
# La base de datos vive en /app/data (monta un disco/volumen persistente ahí)
CMD ["sh", "-c", "node seed.js --if-empty || true; node import-once.js || true; node backfill-desembolsos.js || true; node server.js"]
