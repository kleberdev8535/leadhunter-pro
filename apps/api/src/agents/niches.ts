/**
 * Nichos de busca. `query` é o termo usado na busca textual do Google Places.
 * O ramo atual é alimentação (plaquinhas NFC com cardápio e pedido online); os `legacy` seguem
 * válidos para buscas antigas, mas não aparecem mais nas telas.
 */
export const NICHES = [
  { key: "restaurantes", label: "Restaurantes", query: "restaurante", legacy: false },
  { key: "pizzarias", label: "Pizzarias", query: "pizzaria", legacy: false },
  { key: "hamburguerias", label: "Hamburguerias", query: "hamburgueria", legacy: false },
  { key: "lanchonetes", label: "Lanchonetes", query: "lanchonete", legacy: false },
  { key: "churrascarias", label: "Churrascarias", query: "churrascaria", legacy: false },
  { key: "japoneses", label: "Restaurantes japoneses", query: "restaurante japonês", legacy: false },
  { key: "bares", label: "Bares", query: "bar e petiscaria", legacy: false },
  { key: "cafeterias", label: "Cafeterias", query: "cafeteria", legacy: false },
  { key: "padarias", label: "Padarias", query: "padaria", legacy: false },
  { key: "docerias", label: "Docerias e confeitarias", query: "doceria e confeitaria", legacy: false },
  { key: "sorveterias", label: "Sorveterias", query: "sorveteria", legacy: false },
  { key: "acai", label: "Açaiterias", query: "açaí", legacy: false },
  { key: "marmitarias", label: "Marmitarias", query: "marmitaria", legacy: false },
  { key: "pastelarias", label: "Pastelarias", query: "pastelaria", legacy: false },
  { key: "barbearias", label: "Barbearias", query: "barbearia", legacy: true },
  { key: "saloes", label: "Salões de beleza", query: "salão de beleza", legacy: true },
  { key: "odonto", label: "Clínicas odontológicas", query: "clínica odontológica", legacy: true },
  { key: "clinicas", label: "Clínicas médicas", query: "clínica médica", legacy: true },
  { key: "academias", label: "Academias", query: "academia", legacy: true },
  { key: "personal", label: "Personal trainers", query: "personal trainer", legacy: true },
  { key: "oficinas", label: "Oficinas mecânicas", query: "oficina mecânica", legacy: true },
  { key: "roupas", label: "Lojas de roupas", query: "loja de roupas", legacy: true },
  { key: "imobiliarias", label: "Imobiliárias", query: "imobiliária", legacy: true },
  { key: "advogados", label: "Advogados", query: "escritório de advocacia", legacy: true },
  { key: "contabilidades", label: "Contabilidades", query: "contabilidade", legacy: true },
  { key: "petshops", label: "Pet shops", query: "pet shop", legacy: true },
  { key: "escolas", label: "Escolas", query: "escola", legacy: true },
  { key: "servicos", label: "Empresas de serviços", query: "empresa de serviços", legacy: true },
  { key: "tecnologia", label: "Empresas de tecnologia", query: "empresa de tecnologia", legacy: true },
] as const;

export type NicheKey = (typeof NICHES)[number]["key"];
export const NICHE_KEYS = NICHES.map((n) => n.key) as [NicheKey, ...NicheKey[]];
export const nicheByKey = (key: string) => NICHES.find((n) => n.key === key);

/** O lead é do ramo de alimentação? (pelo nicho da busca ou pela categoria do Google) */
export const isFood = (text: string | null | undefined) =>
  !!text && /restaurant|pizza|hamburg|lanch|churrasc|japon|sushi|\bbar(es)?\b|petisc|caf[eé]|padaria|doceria|confeit|sorvet|a[cç]a[ií]|marmit|pastel|delivery|comida|gastr/i.test(text);
