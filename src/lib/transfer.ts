export interface WalletProvider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
  on(event: string, listener: (value: unknown) => void): void
  removeListener(event: string, listener: (value: unknown) => void): void
}

export function qkcUnits(text: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{0,18}))?$/.exec(text.trim())
  if (!match || match[1].length > 78) return null
  const value = BigInt(match[1]) * 10n ** 18n + BigInt((match[2] ?? '').padEnd(18, '0'))
  return value > 0n && value < 2n ** 256n ? value : null
}

export function firstAccount(accounts: unknown): string {
  const account = Array.isArray(accounts) && accounts[0]
  return typeof account === 'string' && /^0x[\da-f]{40}$/i.test(account) ? account : ''
}

function quantity(value: unknown): bigint {
  if (typeof value !== 'string' || !/^0x[\da-f]+$/i.test(value)) throw new Error('Invalid wallet RPC response.')
  return BigInt(value)
}

const hex = (value: bigint) => '0x' + value.toString(16)
const word = (value: bigint) => value.toString(16).padStart(64, '0')
const DESTINATION_GAS = 9000n

async function readGasPrice(wallet: WalletProvider) {
  return quantity(await wallet.request({ method: 'eth_gasPrice' }))
}

export async function estimateDestinationFee(wallet: WalletProvider) {
  const gasPrice = await readGasPrice(wallet)
  return { gas: DESTINATION_GAS, gasPrice, fee: DESTINATION_GAS * gasPrice }
}

export async function switchSource(wallet: WalletProvider, source: string) {
  const chainId = hex(BigInt(source))
  await wallet.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] })
}

export async function sendTransfer(wallet: WalletProvider, source: string, destination: string, account: string,
  amount: bigint, outbox: string) {
  if (source === destination || !firstAccount([account]) || amount <= 0n) throw new Error('Invalid transfer.')
  const chainId = hex(BigInt(source))
  async function checkWallet() {
    const [chain, accounts] = await Promise.all([
      wallet.request({ method: 'eth_chainId' }), wallet.request({ method: 'eth_accounts' }),
    ])
    if (quantity(chain) !== BigInt(source) || firstAccount(accounts).toLowerCase() !== account.toLowerCase()) {
      throw new Error('The wallet account or source chain changed. Review the transfer and try again.')
    }
  }
  await checkWallet()
  const { gasPrice, fee } = await estimateDestinationFee(wallet)
  const value = amount + fee
  if (value >= 2n ** 256n) throw new Error('Amount plus destination gas exceeds the transfer limit.')
  // send(uint256,address,uint256,uint64,bool,bytes), a move to the same account with empty data.
  const args = [BigInt(destination), BigInt(account), amount, DESTINATION_GAS, 1n, 192n, 0n]
  const tx = { from: account, to: outbox, value: hex(value), gasPrice: hex(gasPrice),
    data: '0xf7f7c1c9' + args.map(word).join(''), chainId }
  await checkWallet()
  const hash = await wallet.request({ method: 'eth_sendTransaction', params: [tx] })
  if (typeof hash !== 'string' || !/^0x[\da-f]{64}$/i.test(hash)) {
    throw new Error('MetaMask returned no transaction hash. Check wallet activity before sending again.')
  }
  return hash
}
