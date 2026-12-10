FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

RUN npm install --global pnpm@11.19.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY scripts/ativar-hooks.mjs ./scripts/ativar-hooks.mjs
RUN pnpm install --frozen-lockfile
COPY . .
RUN mkdir -p public && pnpm build && pnpm build:provisionamento && pnpm build:diagnostico-tekfarma

FROM node:24-bookworm-slim AS ocr-build
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl cmake g++ make pkg-config libleptonica-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /ocr
RUN curl --fail --silent --show-error --location \
      https://codeload.github.com/tesseract-ocr/tesseract/tar.gz/refs/tags/5.5.5 -o fonte.tar.gz \
    && echo 'b02cf6f37cfc95be5bf7e4b2d39e51997b1ac41f7beb4e2bd16777bb67561c79  fonte.tar.gz' | sha256sum -c - \
    && tar -xzf fonte.tar.gz --strip-components=1 \
    && cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
      -DBUILD_TRAINING_TOOLS=OFF -DBUILD_TESTS=OFF -DDISABLE_ARCHIVE=ON -DDISABLE_CURL=ON \
      -DOPENMP_BUILD=OFF -DENABLE_NATIVE=OFF -DENABLE_LTO=OFF -DGRAPHICS_DISABLED=ON \
    && cmake --build build --parallel 2 --target tesseract

FROM node:24-bookworm-slim AS ocr
RUN apt-get update \
    && apt-get install -y --no-install-recommends liblept5 tesseract-ocr-por tesseract-ocr-eng util-linux \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ocr-build /ocr/build/bin/tesseract /usr/local/bin/tesseract
ENV TESSDATA_PREFIX=/usr/share/tesseract-ocr/5/tessdata
USER node
RUN prlimit --as=536870912 -- tesseract --list-langs | tee /tmp/idiomas-ocr \
    && grep -Fx por /tmp/idiomas-ocr && grep -Fx eng /tmp/idiomas-ocr && rm /tmp/idiomas-ocr

FROM ocr AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000

COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/src/lib/db/migrations ./src/lib/db/migrations
COPY --from=build --chown=node:node /app/.next/provisionar-proprietario.cjs ./scripts/provisionar-proprietario.cjs
COPY --from=build --chown=node:node /app/.next/diagnosticar-tekfarma.cjs ./scripts/diagnosticar-tekfarma.cjs

EXPOSE 3000
CMD ["node", "server.js"]
