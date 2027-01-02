# The bridge (ADR 0007). Not Alpine: Temporal's SDK needs glibc. It opens no port.
FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /app
# The SDK's native part looks for the system's certificates, and the slim image has none.
RUN apt-get update && apt-get install --yes --no-install-recommends ca-certificates
COPY package.json package-lock.json ./
# The SDK brings its native part for five systems. Only this one's is kept.
RUN npm ci --omit=dev --ignore-scripts \
  && find node_modules/@temporalio/core-bridge/releases -mindepth 1 -maxdepth 1 ! -name "$(uname -m)-unknown-linux-gnu" -exec rm -r {} +

# The workflow's code, prepared (src/bundle.ts). On the builder's own processor: the result is plain JavaScript.
FROM --platform=$BUILDPLATFORM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS bundle
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src ./src
RUN node src/bundle.ts /app/workflow-bundle.js

FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
WORKDIR /app
# The memory limit is about 80% of the container's (deploy/compose.yaml).
ENV NODE_ENV=production NODE_OPTIONS=--max-old-space-size=600 BRIDGE_WORKFLOW_BUNDLE=/app/workflow-bundle.js
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY --from=bundle /app/workflow-bundle.js ./
USER node
# Not through npm, so that the signal to stop reaches the program.
CMD ["node", "src/main.ts"]
