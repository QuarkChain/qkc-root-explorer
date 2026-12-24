# QuarkChain Root Explorer

Root chain overview, block lookup by decimal number or 0x-prefixed hash, and configurable links to shard Blockscout explorers. Shard links open in a new tab. The sidebar shard list can be collapsed; Home opens the root chain overview. Light and dark themes are available at the bottom of the sidebar.

## Development

Use Node.js 22.18 or later, run `npm install`, then `npm run dev`.
Run `npm run build` to type-check and build, or `npm run preview` to preview the build.

## Configuration

Edit `public/config.json` to configure networks and shard explorers:

| Field | Description |
| --- | --- |
| `defaultNetwork` | Default network ID |
| `networks[].id`, `name` | Network identifier and display name |
| `rootRpcUrl` | Same-origin RPC proxy path, normally `/rpc` |
| `rootExplorerUrl` | Public root explorer URL; set to the deployed site URL |
| `shards[].chainId` | Unique decimal EVM chain ID used to map shard headers |
| `shards[].shardId` | Optional shard identifier, independent of the EVM chain ID |
| `shards[].name` | Sidebar display name |
| `shards[].explorerUrl` | Blockscout base URL |
| `shards[].enabled` | Optional boolean; defaults to true |
| `shards[].sortOrder` | Optional nonnegative integer; defaults to array order |

The existing shard addresses are initial configuration; replace them with your actual Blockscout deployments as needed.

The development and preview servers proxy `/rpc` to `http://65.108.230.142:18391/` by default. Set `ROOT_RPC_UPSTREAM` in `.env.local` to override it. The browser only calls the same-origin proxy.

## Production

Serve `dist/` with SPA fallback and a server-side `/rpc` proxy. Vite's development proxy is not included in the static build. Example Nginx locations inside your site's server block:

```nginx
location / {
    try_files $uri $uri/ /index.html;
}

location = /rpc {
    proxy_pass http://65.108.230.142:18391/;
    proxy_set_header Host $proxy_host;
    proxy_connect_timeout 5s;
    proxy_read_timeout 15s;
}
```

Keep `config.json` uncached so network changes are picked up on reload. The overview loads the latest height, latest block time, and six recent blocks; Refresh updates these values.
