# Service: image generation - flux3-image-gen (ComfyUI)

Generate an image from a text prompt with the Flux.3 Klein model.
The workflow expands your prompt internally with a prompt-enhancement LLM before
sampling, so a clear, concise request works best - no need to pad it with style
boilerplate.

Use when: the user asks to create, draw, generate, or render an image, picture,
illustration, artwork, wallpaper, or portrait - in any language.

Parameters:
- `prompt` (string, required): a clear description of the image to create.
  Write it in English as a direct description of the subject, setting, and any
  explicit constraints from the user (colors, counts, composition, style).
  Translate and keep the user's intent instead of copying colloquial text
  verbatim; leave fine visual detailing to the workflow's internal prompt
  enhancer, which expands short requests into full captions.

Limitations: this workflow generates from text only - to edit an existing image,
use the image editing workflow instead. Generation switches the GPU to ComfyUI
and unloads the current text model, and the sampler runs 50 steps, so it takes
longer than a text answer - typically one to three minutes once the workflow is
warm.