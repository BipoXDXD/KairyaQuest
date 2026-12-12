"""Registra no `Base.metadata` as tabelas de todos os modulos.

Para quem roda sem o app, como `privacy/reapply.py`. Fica fora de `modules/`:
`operations` depende de `privacy`, e a classificacao nao pode importar de volta os
modelos dele.
"""

import kairyaquest.modules.operations.models
import kairyaquest.modules.privacy.classification  # noqa: F401
