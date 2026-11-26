# Adoção da zona que já existe na conta (fora do estado do site): o plano a importa em vez de
# criá-la, e a Cloudflare não recusa o nome repetido (erro 1061). O ID vem do `plan` do
# infra-runner, que consulta a zona por nome e conta só no modo de criação; vazio, o bloco não
# importa nada e a zona é criada. Com a zona já no estado, sob o mesmo ID, o bloco é inerte. A
# importação fica no plano salvo: só acontece no apply, depois da confirmação.
import {
  for_each = var.zone_import_id == "" ? toset([]) : toset([var.zone_import_id])
  to       = module.site.cloudflare_zone.site
  id       = each.value
}
