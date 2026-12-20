FROM ghcr.io/sagernet/sing-box:v1.14.10
LABEL io.goldcage.egress="guard-v1"

RUN apk add --no-cache jq py3-pysocks ca-certificates && nft --version
COPY egress.py /usr/local/lib/egress.py
COPY gateway.sh /usr/local/bin/gateway
RUN sed -i 's/\r$//' /usr/local/bin/gateway && chmod 755 /usr/local/bin/gateway
ENTRYPOINT ["/usr/local/bin/gateway"]
