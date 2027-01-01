# The web app. It belongs to one environment: the three NEXT_PUBLIC_* values are written into the JavaScript here
# (spec 006 rule 7). They are public. Never pass a secret as a build argument: it stays readable in the image.

# Runs on the builder's own processor, also for an image for the other one: what it makes is plain JavaScript.
FROM --platform=$BUILDPLATFORM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_APP_URL
# The commit. Next.js puts it into every page, where the smoke test reads it.
ARG NEXT_DEPLOYMENT_ID
# `next build` alone does not notice a missing value. This names it and stops.
RUN node --disable-warning=ExperimentalWarning --input-type=module -e 'const { getEnv } = await import("/app/src/lib/env.ts"); getEnv();' \
  && test -n "$NEXT_DEPLOYMENT_ID" \
  && npm run build
# Image resizing is not used, and its native library would be the one for the builder's processor.
RUN rm -rf .next/standalone/node_modules/@img .next/standalone/node_modules/sharp \
  && mv .next/static .next/standalone/.next/static \
  && mkdir .next/standalone/.next/cache

FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build /app/.next/standalone ./
USER node
EXPOSE 3000
CMD ["node", "server.js"]
