# QuarkChain Root Explorer

A Vue 3 and TypeScript explorer for the QuarkChain root chain. Browse recent root blocks, look up a block by height or hash, and open included shard blocks in their Blockscout explorers.

## Development and builds

Use Node.js 22.18 or later.

```sh
npm ci
cp .env.example .env
npm run dev
```

The [environment template](.env.example) selects `testnet` by default. To switch to mainnet, set `EXPLORER_NETWORK=mainnet` in `.env`. Restart the dev server after changing it, or run `npm run build` to build the selected network into `dist/`. Use the same `.env` with `npm run preview` so the preview proxy matches the build.

## Configuration

- [`config/testnet-config.json`](config/testnet-config.json) configures the testnet root node and eight shard explorers (110001–110008).
- [`config/mainnet-config.json`](config/mainnet-config.json) starts with a blank name and upstream and an empty shard list. It builds with those defaults.

Each file contains the network display `name`, its `rootRpcUpstream` for Vite dev and preview, and the list of `shards`. A shard has a decimal `chainId` string, a `name`, and its Blockscout `explorerUrl`. Optional `enabled` and `sortOrder` fields control visibility and ordering.

The browser calls `/rpc`. The build includes the selected network name and shard list. The upstream address stays on the server.

The overview refreshes every 15 seconds. Map each chain ID to its HTTP port in `shardRpcPorts` on the root RPC host. For QKC headers, PoW difficulty is the integer encoded by `mixHash`. Block time is the difference from the parent timestamp. Blockscout supplies the first page of pending transactions (a plus sign indicates more results).

## Deployment

Serve `dist/` with an SPA fallback to `index.html`. Proxy `/rpc` to the upstream for the selected network. This example uses Nginx.

```nginx
# Repeat these three locations for each enabled shard, using its configured ports.
location = /shards/110001/rpc {
    proxy_pass http://root-node.example:18545/;
}
location = /shards/110001/pending {
    proxy_pass http://root-node.example:8101/api/v2/transactions?filter=pending;
}

location / {
    try_files $uri $uri/ /index.html;
}

location = /rpc {
    proxy_pass http://root-node.example:18391/;
    proxy_set_header Host $proxy_host;
}
```

Files in [`public/`](public/) are served directly, including the favicon. Vue imports the logo and styles from [`src/assets/`](src/assets/).
