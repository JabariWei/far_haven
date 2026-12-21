# FarHaven（远栖）管理面板容器：随 Docker 自动启动，通过 docker.sock 管理各实例容器。
ARG PANEL_BASE_IMAGE=goldcage-work-net:latest

FROM ${PANEL_BASE_IMAGE} AS builder
RUN apk add --no-cache rust cargo build-base
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN --mount=type=cache,target=/root/.cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release -p goldcage-server && \
    cp target/release/goldcage-server /goldcage-server

FROM ${PANEL_BASE_IMAGE} AS runtime
RUN apk add --no-cache docker-cli docker-cli-compose tar ca-certificates && \
    docker --version && docker compose version
COPY --from=builder /goldcage-server /usr/local/bin/goldcage-server
EXPOSE 8787
ENTRYPOINT ["/usr/local/bin/goldcage-server", "serve"]
CMD []
