# Fetch one immutable version of the upstream LiveSync tools. This is a separate
# stage so its cache survives changes to the CouchDB base image.
# Update the pin with `deno task update:upstream`.
FROM scratch AS livesync
ARG LIVESYNC_VERSION=f55e54019ac72b20660e0ad88d7652b8a50f7bf2
ADD https://github.com/vrtmrz/obsidian-livesync.git#${LIVESYNC_VERSION}:utils /utils

FROM docker.io/couchdb:3.5.4

# Add metadata labels for Docker Hub integration
LABEL org.opencontainers.image.title="CouchDB for Obsidian LiveSync"
LABEL org.opencontainers.image.description="A Docker container that configures CouchDB specifically for use with Obsidian LiveSync, automating the setup process from the provisioning source provided by obsidian-livesync's maintainer"
LABEL org.opencontainers.image.url="https://hub.docker.com/r/oleduc/docker-obsidian-livesync-couchdb"
LABEL org.opencontainers.image.source="https://github.com/oleduc/docker-obsidian-livesync-couchdb"
LABEL org.opencontainers.image.documentation="https://github.com/oleduc/docker-obsidian-livesync-couchdb#readme"
LABEL org.opencontainers.image.licenses="MIT"
LABEL org.opencontainers.image.authors="oleduc"
LABEL org.opencontainers.image.vendor="oleduc"

# Install dependencies
RUN apt-get update && apt-get install -y \
    curl \
    ca-certificates \
    unzip \
    && rm -rf /var/lib/apt/lists/*

# Install Deno
RUN curl -fsSL https://deno.land/install.sh | sh -s v2.9.10

# Add Deno to the PATH
ENV PATH="/root/.deno/bin:$PATH"

# Verify Deno installation
RUN deno --version

# Set a working directory
WORKDIR /scripts

# Copy the TypeScript script into the container
COPY couchdb-setup.ts .
COPY generate-setup-uri /usr/local/bin/generate-setup-uri
COPY provision-livesync /usr/local/bin/provision-livesync

# Copy the upstream setup tools and lockfile
COPY --from=livesync /utils/couchdb/provision.ts /utils/couchdb/livesync-commonlib.ts couchdb/
COPY --from=livesync /utils/setup/generate_setup_uri.ts /utils/setup/livesync-commonlib.ts setup/
COPY --from=livesync /utils/flyio/deno.jsonc /utils/flyio/deno.lock flyio/

# Update the CouchDB config from the provisioning source provided by the plugin maintainer
RUN deno -A /scripts/couchdb-setup.ts

# Cache the locked upstream dependencies and expose the helper commands
RUN deno cache \
    --minimum-dependency-age=0 \
    --config=/scripts/flyio/deno.jsonc \
    --lock=/scripts/flyio/deno.lock \
    --frozen \
    /scripts/couchdb/provision.ts \
    /scripts/setup/generate_setup_uri.ts \
    && chmod 0755 \
        /usr/local/bin/generate-setup-uri \
        /usr/local/bin/provision-livesync

ENV COUCHDB_USER=default
