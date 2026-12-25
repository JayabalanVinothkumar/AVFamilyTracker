#!/usr/bin/env bash
# Tests the app and packs it for the server: dist/va-family-<version>.tar.gz
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="$(cat VERSION)"
[ -z "$(gofmt -l .)" ] || { echo "Run gofmt first."; exit 1; }
go vet ./... && go test ./...
rm -rf "dist/va-family-$VERSION"; mkdir -p "dist/va-family-$VERSION"
CGO_ENABLED=0 GOOS=linux GOARCH="${ARCH:-amd64}" go build -trimpath -ldflags "-s -w -X main.appVersion=$VERSION" -o "dist/va-family-$VERSION/vafamily" .
cp deploy/* THIRD-PARTY.md "dist/va-family-$VERSION/"
tar -C dist -czf "dist/va-family-$VERSION.tar.gz" "va-family-$VERSION"
echo "dist/va-family-$VERSION.tar.gz"
