# Service: image generation - krea2-turbo (ComfyUI)

Fast text-to-image generation with the Krea-2 Turbo model (8 sampling steps;
typically seconds to a minute on this GPU once the workflow is warm).

Use when: the user asks to create, draw, generate, or render an image, picture,
illustration, artwork, wallpaper, or portrait - in any language.

Parameters:
- `prompt` (string, required): an optimized ENGLISH prompt for the image model.
  Describe subject, style, lighting, and composition; translate and enrich the
  user's idea instead of copying colloquial text verbatim.

Limitations: this workflow generates from text only - it cannot edit attached
images. Generating an image switches the GPU to ComfyUI and unloads the current
text model, so it takes longer than a text answer.