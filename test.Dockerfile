FROM docker.io/denoland/deno:2.9.10

WORKDIR /app

# Copy the test files
COPY test-compatibility.ts .
COPY couchdb-setup.ts .
COPY livesync-source.ts .
COPY Dockerfile .
COPY deno.json .

# Pre-cache dependencies
RUN deno cache test-compatibility.ts

# Make the script executable
RUN chmod +x test-compatibility.ts

CMD ["deno", "run", "--allow-net", "--allow-read", "--allow-write", "test-compatibility.ts"]
