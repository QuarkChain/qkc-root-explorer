import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useConfig } from '../config'
import { RootRpc } from '../lib/root-rpc'

export function useNetwork() {
  const config = useConfig()
  const route = useRoute()
  const network = computed(() => config.networks.find((entry) => entry.id === route.query.network) ?? config.networks.find((entry) => entry.id === config.defaultNetwork)!)
  const rpc = computed(() => new RootRpc(network.value.rootRpcUrl))
  const query = computed(() => ({ network: network.value.id }))
  return { config, network, rpc, query }
}
