# Deploy CouchDB for Obsidian LiveSync

This guide deploys the preconfigured CouchDB image, exposes it through an HTTPS reverse proxy, and generates an encrypted Setup URI for Self-hosted LiveSync. It assumes an existing Docker host and does not cover Docker, DNS, or reverse proxy installation.

## Requirements

- Docker Engine with the Compose plugin
- A persistent host path or Docker volume for CouchDB data
- A DNS record for the CouchDB endpoint
- An HTTPS reverse proxy with a publicly trusted certificate
- The Self-hosted LiveSync Obsidian plugin

Mobile clients require HTTPS. Do not expose an unauthenticated CouchDB instance directly to the Internet.

## 1. Deploy CouchDB

Create a working directory and a Compose file:

```yaml
services:
  couchdb:
    image: docker.io/oleduc/docker-obsidian-livesync-couchdb:latest
    container_name: couchdb-obsidian-livesync
    restart: unless-stopped
    environment:
      COUCHDB_USER: ${COUCHDB_USER:?required}
      COUCHDB_PASSWORD: ${COUCHDB_PASSWORD:?required}
    ports:
      - "127.0.0.1:${COUCHDB_PORT:-5984}:5984"
    volumes:
      - "${COUCHDB_DATA:?required}:/opt/couchdb/data"
    healthcheck:
      test:
        - CMD-SHELL
        - curl -fsS -u "$${COUCHDB_USER}:$${COUCHDB_PASSWORD}" http://127.0.0.1:5984/_up || exit 1
      interval: 10s
      timeout: 5s
      retries: 5
```

Use a release tag instead of `latest` when reproducible deployments matter. The image tag fixes the CouchDB version, generated configuration, and bundled LiveSync Setup URI generator as one tested unit.

Create `.env` beside `compose.yaml`:

```dotenv
COUCHDB_USER=obsidian
COUCHDB_PASSWORD=replace-with-a-long-random-password
COUCHDB_PORT=5984
COUCHDB_DATA=/srv/couchdb-obsidian-livesync
```

Protect the environment file and start CouchDB:

```bash
$ chmod 0600 .env
$ docker compose up -d
$ docker compose ps
```

`COUCHDB_DATA` must persist across container replacement. CouchDB creates `_users` and `_replicator` during single-node initialization; no manual API call is required. Self-hosted LiveSync creates and initializes the Vault database when the first client connects.

## 2. Configure the Reverse Proxy

Route the public hostname, for example `obsidian.example.com`, to CouchDB on port `5984`. If the reverse proxy runs as a container, attach both services to a private Docker network instead of publishing CouchDB on every host interface.

The proxy must:

- Terminate HTTPS using a publicly trusted certificate.
- Preserve the request method and body.
- Permit long-lived requests.
- Accept request bodies large enough for attachments.
- Forward the original `Host` and `X-Forwarded-*` headers.

A minimal Nginx location is:

```nginx
location / {
    proxy_pass http://127.0.0.1:5984;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 3600s;
    client_max_body_size 0;
}
```

Adjust `proxy_pass` when Nginx and CouchDB use a shared Docker network. In that case, use the Compose service name, such as `http://couchdb:5984`.

## 3. Verify CouchDB

Check the container locally before testing the public endpoint:

```bash
$ docker compose exec couchdb sh -c \
    'curl -fsS -u "$COUCHDB_USER:$COUCHDB_PASSWORD" http://127.0.0.1:5984/_up'
{"status":"ok"}

$ docker compose exec couchdb sh -c \
    'curl -fsS -u "$COUCHDB_USER:$COUCHDB_PASSWORD" http://127.0.0.1:5984/_all_dbs'
["_replicator","_users"]
```

Now verify the HTTPS endpoint from another machine:

```bash
$ curl -fsS --user 'obsidian:<COUCHDB_PASSWORD>' \
    https://obsidian.example.com/_up
{"status":"ok"}
```

An unauthenticated request returning `401 Unauthorized` is expected. The image enables `require_valid_user` and the CORS settings required by desktop and mobile Obsidian clients.

## 4. Generate a Setup URI

The image bundles the Setup URI generator matching its LiveSync configuration. It does not contact CouchDB, so it can run without network access.

Create a temporary `.livesync-setup.env` file:

```dotenv
LIVESYNC_HOST=https://obsidian.example.com
LIVESYNC_DB=obsidiannotes
LIVESYNC_USER=obsidian
LIVESYNC_PASS=replace-with-the-couchdb-password
LIVESYNC_PASSPHRASE=replace-with-a-vault-encryption-passphrase
uri_passphrase=replace-with-a-different-setup-uri-passphrase
```

The database name should start with a lowercase letter and should be unique per Vault. `LIVESYNC_PASSPHRASE` encrypts synchronized Vault data. `uri_passphrase` encrypts the Setup URI containing the CouchDB credentials and Vault settings; use a different secret for each purpose.

Generate the URI using the same image tag deployed above:

```bash
$ chmod 0600 .livesync-setup.env
$ docker run --rm --network none \
    --env-file .livesync-setup.env \
    docker.io/oleduc/docker-obsidian-livesync-couchdb:latest \
    generate-setup-uri
```

The command prints the Setup URI passphrase, its UTC expiry, an `sls-id-v1:` recovery code, and an `obsidian://setuplivesync?...` URI. The default URI is ephemeral and is usable only within the printed fixed seven-day window. Add `uri_mode=persistent` to the environment file only when an indefinitely reusable URI is required.

Store the URI, passphrase, ID recovery code, and Vault settings in a password manager, then remove the temporary environment file. Do not publish the output or write it to CI logs: it contains encrypted CouchDB credentials and the Vault identity key.

Use this generator for new Vaults. For an existing Vault, export the Setup URI from a working client: it preserves encryption, ID derivation, and replication settings. `id_mode=legacy` disables the random ID key, but does not copy the old client's settings. If regenerating a URI for a Vault originally configured with this generator, reuse the saved `id_recovery_code` and the original connection and encryption settings.

## 5. Configure Obsidian

Back up an existing Vault before enabling synchronization. A wrong choice during the initial merge can remove local or remote data.

1. Install and enable the **Self-hosted LiveSync** community plugin on one device.
2. Open the plugin setup wizard and paste the generated Setup URI.
3. Enter the `uri_passphrase` value when prompted.
4. Let the first device finish creating and uploading the remote database.
5. Configure additional devices with the same Setup URI only after the first synchronization completes.

## Upgrade from 1.0.3

The server upgrade keeps the existing CouchDB database and client settings. Keep the same public URL, database name, CouchDB credentials, and Vault encryption settings. You do not need to regenerate a Setup URI or reset sync on devices that already work.

Before removing the old container, identify the existing data mount. This matters if you used the old `docker run` example without a volume: CouchDB created an anonymous volume. Substitute your container name below.

```bash
$ docker inspect couchdb-obsidian-livesync --format \
    '{{range .Mounts}}{{if eq .Destination "/opt/couchdb/data"}}{{.Type}} {{.Name}} {{.Source}}{{end}}{{end}}'
```

For a Docker volume, reuse the printed name. With `docker run`, pass `--mount type=volume,src=<existing-volume-name>,dst=/opt/couchdb/data`; with Compose, declare it as an external volume using that exact `name`. For a bind mount, reuse the printed host path. Preserve any custom CouchDB configuration separately. If you mount your own `local.ini` or override settings in `local.d`, verify the effective authentication, CORS, and single-node settings after the upgrade; those files can mask the image defaults.

Stop CouchDB before backing up its data files. Keep the previous image tag and a consistent backup so you can restore both if you need to roll back. For the Compose service above:

```bash
$ docker compose stop couchdb
# Take a consistent backup or snapshot here.
$ docker compose pull couchdb
$ docker compose up -d couchdb
$ docker compose ps
```

Keep the updated service attached to the same `/opt/couchdb/data` mount. Avoid `docker compose down -v` and `docker rm -v`; they can delete the data volume. Single-node startup creates missing `_users` and `_replicator` databases. Check `/_all_dbs` for the existing Vault database, then verify that a configured device can sync before adding devices.

## Optional server provisioning

The first client can create its database. To pre-create a new database instead, run the bundled upstream provisioning tool after CouchDB is healthy:

```bash
$ docker compose exec \
    -e database=obsidiannotes \
    couchdb provision-livesync
```

The command uses the container's `COUCHDB_USER` and `COUCHDB_PASSWORD` and reapplies upstream server settings through CouchDB's configuration API. It accepts an already initialized compatible database and exits with an error on an unrecognized or incompatible version. Leave out this command during a normal container upgrade.

The Setup URI is bootstrap material, not a backup. Keep the Vault encryption passphrase, Setup URI passphrase, ID recovery code, CouchDB credentials, and database backups in separate secure storage.
