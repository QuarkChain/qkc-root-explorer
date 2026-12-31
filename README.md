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

The browser calls `/rpc`. The build includes the selected network name, shard list, and public shard RPC URLs from `shardRpcUpstreams`. The root upstream address stays on the server.

Cross-shard transfers use the MetaMask provider injected at `window.ethereum`. The page reads the current account and chain without prompting. If no account is available, select **Connect MetaMask** to connect. The default source is the wallet's active shard if configured. Otherwise the page requests a switch to the first shard once connected. Selecting **From** requests a switch to that shard. Selecting **To** only sets the destination.

**Recipient** shows the connected wallet address as a placeholder. Leave it blank to send to yourself on the destination shard, or enter another valid, non-zero address. Fee estimates, Max, and transfer history use the resolved recipient address.

History labels transfers as **IN**, **OUT**, or **SELF** relative to the connected wallet, and links the counterparty address to its shard explorer: the source shard for incoming transfers and destination shard for outgoing transfers. Self transfers hide the address in the list. Open a transfer to view **From** and **To** with their shard names, copy the full addresses, or open them in their respective shard explorers.

If MetaMask returns `4902` (unknown chain), **Add network** offers to register the shard's public RPC URL. A canceled switch leaves **Switch network** available for retry. Only **Send** submits a transaction, after checking the source chain and account again.

Only after MetaMask confirms that it added the shard does the app disconnect this site with `wallet_revokePermissions` and call `eth_requestAccounts` once. If you cancel reconnection, **Connect MetaMask** lets you retry. After reconnecting, the app checks the account and switches to the selected source if needed. Existing networks, failed additions and authorization errors (`4100`) do not trigger reconnection.

If disconnection fails after adding the shard, **Retry connection** retries disconnection and reconnection without adding the network again. This temporary state is kept only while the page is open.

The overview refreshes every 15 seconds. Map each chain ID to its full RPC URL in `shardRpcUpstreams`. Testnet uses `https://rpc.testnet.quarkchain.io/shard/0` through `/shard/7` for chain IDs 110001–110008. For QKC headers, PoW difficulty is the integer encoded by `mixHash`. Block time is the difference from the parent timestamp. Blockscout supplies the first page of pending transactions (a plus sign indicates more results).

## Deployment

Serve `dist/` with an SPA fallback to `index.html`. Proxy `/rpc` to the upstream for the selected network. This example uses Nginx.

```nginx
# Repeat these two locations for each enabled shard, using its configured URLs.
location = /shards/110001/rpc {
    proxy_pass https://rpc.testnet.quarkchain.io/shard/0;
    proxy_ssl_server_name on;
    proxy_set_header Host $proxy_host;
}
location = /shards/110001/pending {
    proxy_pass http://root-node.example:8101/api/v2/transactions?filter=pending;
}

location / {
    try_files $uri $uri/ /index.html;
}

location = /rpc {
    proxy_pass https://rpc.testnet.quarkchain.io/;
    proxy_ssl_server_name on;
    proxy_set_header Host $proxy_host;
}
```

Files in [`public/`](public/) are served directly, including the favicon. Vue imports the logo and styles from [`src/assets/`](src/assets/).
