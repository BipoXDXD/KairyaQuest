"""O pacote precisa ser importável sem manipular sys.path (README s4)."""

import kairyaquest


def test_package_is_importable() -> None:
    assert kairyaquest.__doc__ is not None
