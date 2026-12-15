"""Turntable da Kairya: GLB -> 72 PNGs, rodado pelo Blender (nao pelo Python).

Uso:
    blender -b --python-exit-code 1 -P scripts/kairya_turntable.py -- \
        --input <glb> --frames-dir <dir>

O `--python-exit-code 1` faz o Blender sair com erro se o script falhar.

Limpa os `frame_*.png` antigos do --frames-dir, importa o GLB preservando
malha e texturas PBR (sem decimacao destrutiva), escala para a altura-alvo,
centraliza, orbita a camera retrato (68 mm) com iluminacao de estudio de seis
pontos + ambiente especular separado do fundo via Light Path em Cycles Metal
GPU (AgX - Medium High Contrast, supersampling 2x = 960x1200) e grava
`frame_0000.png`.... Contagem, tamanho-base, altura e fundo vem de
`turntable_params.py`. O `bpy` so existe dentro do Blender, por isso este
arquivo fica fora do mypy e do pytest.
"""

import argparse
import importlib
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
params = importlib.import_module("turntable_params")

# Estudio de seis pontos: (posicao x, y, z em metros, energia W, largura, altura, RGB).
STUDIO_LIGHTS = (
    ("key", (1.6, -2.5, 1.15), 220.0, 0.85, 1.60, (1.00, 0.97, 0.94)),
    ("fill", (-2.2, -1.9, 0.20), 75.0, 1.50, 2.00, (0.88, 0.93, 1.00)),
    ("low_fill", (0.2, -2.4, -0.55), 65.0, 1.40, 0.90, (0.95, 0.96, 1.00)),
    ("rim_l", (-1.5, 2.2, 1.05), 190.0, 0.60, 1.90, (0.95, 0.97, 1.00)),
    ("rim_r", (1.6, 2.1, 0.65), 165.0, 0.55, 1.70, (1.00, 0.92, 0.80)),
    ("top", (0.0, -0.35, 2.50), 65.0, 0.80, 0.80, (1.00, 0.98, 0.96)),
)
CAMERA_LENS_MM = 68.0
CAMERA_ORBIT_RADIUS_M = 3.55
CAMERA_HEIGHT_M = 0.14
SUPERSAMPLE_PERCENT = 200
CYCLES_SAMPLES = 36


def _parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--frames-dir", required=True, type=Path)
    return parser.parse_args(argv)


def _hex_to_linear(hex_color: str) -> tuple[float, float, float]:
    def channel(i: int) -> float:
        value = int(hex_color[1 + 2 * i : 3 + 2 * i], 16) / 255
        return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4

    return channel(0), channel(1), channel(2)


def _import_and_join(path: Path) -> bpy.types.Object:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        raise SystemExit("GLB sem malhas")
    for obj in bpy.context.scene.objects:
        obj.select_set(False)
    for obj in meshes:
        world_matrix = obj.matrix_world.copy()
        obj.parent = None
        obj.matrix_world = world_matrix
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def _scale_and_center(obj: bpy.types.Object) -> None:
    factor = params.scale_factor(obj.dimensions.z)
    obj.scale = (factor, factor, factor)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    center = sum(corners, Vector()) / 8
    obj.location -= center
    bpy.ops.object.transform_apply(location=True, rotation=False, scale=False)


def _calibrate_materials(obj: bpy.types.Object) -> None:
    """Calibra albedo e especularidade PBR para AgX sem lavar vermelhos e pretos."""
    seen: set[int] = set()
    for mat in obj.data.materials:
        if not mat or id(mat) in seen or not mat.use_nodes or not mat.node_tree:
            continue
        seen.add(id(mat))
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue
        base_input = bsdf.inputs["Base Color"]
        if base_input.is_linked:
            link = base_input.links[0]
            src_sock = link.from_socket
            nt.links.remove(link)

            gamma = nt.nodes.new("ShaderNodeGamma")
            gamma.inputs["Gamma"].default_value = 1.14

            hsv = nt.nodes.new("ShaderNodeHueSaturation")
            hsv.inputs["Hue"].default_value = 0.5
            hsv.inputs["Saturation"].default_value = 1.18
            hsv.inputs["Value"].default_value = 0.90

            nt.links.new(src_sock, gamma.inputs["Color"])
            nt.links.new(gamma.outputs["Color"], hsv.inputs["Color"])
            nt.links.new(hsv.outputs["Color"], base_input)

        spec = bsdf.inputs.get("Specular IOR Level")
        if spec is not None and not spec.is_linked:
            spec.default_value = 0.42


def _add_light(
    name: str,
    location: tuple[float, float, float],
    energy: float,
    size_x: float,
    size_y: float,
    color: tuple[float, float, float],
    target: bpy.types.Object,
) -> None:
    light_data = bpy.data.lights.new(name, "AREA")
    light_data.shape = "RECTANGLE"
    light_data.energy = energy
    light_data.size = size_x
    light_data.size_y = size_y
    light_data.color = color
    light = bpy.data.objects.new(name, light_data)
    light.location = location
    bpy.context.scene.collection.objects.link(light)
    track = light.constraints.new("TRACK_TO")
    track.target = target
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"


def _configure_cycles_device(scene: bpy.types.Scene) -> None:
    scene.render.engine = "CYCLES"
    gpu_ready = False
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        for dev in prefs.devices:
            if dev.type == "METAL":
                dev.use = True
                gpu_ready = True
        if not gpu_ready:
            prefs.compute_device_type = "NONE"
    except KeyError:
        gpu_ready = False
    except TypeError:
        gpu_ready = False
    scene.cycles.device = "GPU" if gpu_ready else "CPU"
    scene.cycles.samples = CYCLES_SAMPLES
    scene.cycles.use_denoising = True


def _setup_world(scene: bpy.types.Scene) -> None:
    world = bpy.data.worlds.new("bg")
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out_w = nt.nodes.new("ShaderNodeOutputWorld")
    mix_w = nt.nodes.new("ShaderNodeMixShader")
    lp = nt.nodes.new("ShaderNodeLightPath")

    bg_cam = nt.nodes.new("ShaderNodeBackground")
    r, g, b = _hex_to_linear(params.BACKGROUND_HEX)
    bg_cam.inputs[0].default_value = (r, g, b, 1.0)
    bg_cam.inputs[1].default_value = 1.0

    bg_env = nt.nodes.new("ShaderNodeBackground")
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    sep_xyz = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.04, 0.045, 0.055, 1.0)
    ramp.color_ramp.elements[1].position = 0.80
    ramp.color_ramp.elements[1].color = (0.28, 0.30, 0.34, 1.0)
    bg_env.inputs[1].default_value = 0.36

    nt.links.new(tex_coord.outputs["Generated"], sep_xyz.inputs["Vector"])
    nt.links.new(sep_xyz.outputs["Z"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg_env.inputs[0])
    nt.links.new(lp.outputs["Is Camera Ray"], mix_w.inputs["Fac"])
    nt.links.new(bg_env.outputs["Background"], mix_w.inputs[1])
    nt.links.new(bg_cam.outputs["Background"], mix_w.inputs[2])
    nt.links.new(mix_w.outputs["Shader"], out_w.inputs["Surface"])
    scene.world = world


def _setup_scene() -> bpy.types.Object:
    scene = bpy.context.scene
    target = bpy.data.objects.new("target", None)
    target.location = (0.0, 0.0, 0.02)
    scene.collection.objects.link(target)

    cam_data = bpy.data.cameras.new("cam")
    cam_data.lens = CAMERA_LENS_MM
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    track = cam.constraints.new("TRACK_TO")
    track.target = target
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"

    for spec in STUDIO_LIGHTS:
        _add_light(*spec, target=target)

    _configure_cycles_device(scene)
    _setup_world(scene)

    scene.render.resolution_x, scene.render.resolution_y = params.RENDER_SIZE
    scene.render.resolution_percentage = SUPERSAMPLE_PERCENT
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.20
    return cam


def main() -> None:
    args = _parse_args()
    args.frames_dir.mkdir(parents=True, exist_ok=True)
    for old in args.frames_dir.glob("frame_*.png"):
        old.unlink()
    obj = _import_and_join(args.input)
    _scale_and_center(obj)
    _calibrate_materials(obj)
    cam = _setup_scene()
    scene = bpy.context.scene
    for i, angle in enumerate(params.camera_angles(params.FRAMES)):
        cam.location = (
            CAMERA_ORBIT_RADIUS_M * math.sin(angle),
            -CAMERA_ORBIT_RADIUS_M * math.cos(angle),
            CAMERA_HEIGHT_M,
        )
        scene.render.filepath = str(args.frames_dir / f"frame_{i:04d}.png")
        bpy.ops.render.render(write_still=True)


main()
