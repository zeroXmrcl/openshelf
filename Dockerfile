FROM node:22-alpine AS base
RUN apk add --no-cache libc6-compat
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
RUN npm run build

FROM base AS runner
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
ENV DATA_DIR=/data

RUN addgroup -g 10001 books \
  && adduser -S -u 10001 -G books books \
  && mkdir -p /data \
  && chown -R books:books /data

COPY --from=builder --chown=books:books /app/public ./public
COPY --from=builder --chown=books:books /app/.next/standalone ./
COPY --from=builder --chown=books:books /app/.next/static ./.next/static
COPY --from=builder --chown=books:books /app/data ./data

USER 10001
EXPOSE 3000
CMD ["node", "server.js"]
