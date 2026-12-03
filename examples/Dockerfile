# syntax=docker/dockerfile:1
# One image per example, all behind the same server (shared/server/server.mjs).
# The SPA ships dist/ (static); Astro ships dist/client + dist/server (a
# self-contained SSR bundle, vite.ssr.noExternal), so the runtime needs no node_modules.
#   docker build --build-arg EXAMPLE=01-react-spa   -t luxel-examples:react-spa .
#   docker build --build-arg EXAMPLE=02-react-astro -t luxel-examples:react-astro .

FROM node:24-alpine AS build
WORKDIR /src
ENV ASTRO_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY shared/app-template/package.json shared/app-template/
COPY 01-react-spa/package.json 01-react-spa/
COPY 02-react-astro/package.json 02-react-astro/
RUN npm ci --no-audit --no-fund
COPY . .
ARG EXAMPLE
RUN test -n "$EXAMPLE" && npm run build -w "$EXAMPLE"

FROM node:24-alpine
ARG EXAMPLE
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY --from=build /src/shared/server/ ./server/
COPY --from=build /src/${EXAMPLE}/dist ./dist
USER node
EXPOSE 8080
CMD ["node", "server/server.mjs", "dist"]
