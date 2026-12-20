# Runner image for the network-isolated acceptance fixture (scripts/isolated-fixture.mjs).
# Holds only dependencies and Chromium; no source, no environment, no credentials. The
# repository is copied in at run time and the container then joins an internal-only network.
# Built from package.json and pnpm-lock.yaml alone (the build context holds nothing else).
FROM node:22.24.0-bookworm
WORKDIR /work
COPY package.json pnpm-lock.yaml ./
RUN npm install -g pnpm@10.20.0 && pnpm install --frozen-lockfile
RUN pnpm exec playwright install --with-deps chromium
CMD ["sleep", "infinity"]
