# Service: image editing - flux3-image-edit (ComfyUI)

Edit an existing image according to a user's instruction using the Flux.3 Klein model.
This workflow transforms an uploaded image while preserving its core content and composition.

Use when: the user uploads an image AND asks to edit, transform, modify, or change it -
for example "make it look like a watercolor painting", "remove the background", "add a sunset",
"change the style to anime", or any other image transformation request in any language.
Also use it to edit an image generated earlier in this conversation.

Parameters:
- `prompt` (string, required): an editing instruction describing how to transform the image.
  Write it as a clear directive: "Transform into watercolor style with soft edges and blended colors",
  "Replace the sky with a dramatic sunset", "Remove the person from the background".
  The workflow uses the instruction as written - its internal prompt-enhancement LLM is disabled
  on this machine - so a concise but specific directive works best; add concrete visual details
  (colors, materials, lighting) when the user's request is vague.
- `use_attachments` (boolean, required): must be `true` to use the images attached to the message.

Requirements:
- An image MUST be available as the edit source, in this order of preference:
  1. Images attached to the current message (set `use_attachments: true`).
  2. An image generated earlier in this conversation - the orchestrator supplies
     the most recent one automatically when no attachment is present; just call
     the tool without `use_attachments`.
- Only if NEITHER exists, do NOT call this tool - either ask the user to upload an image,
  or use a text-to-image workflow if they want to generate from scratch instead.

Limitations:
- This workflow edits ONE image at a time (the first attachment is used).
- Editing switches the GPU to ComfyUI and unloads the current text model, so it takes longer
  than a text answer - the sampler runs 50 steps, typically one to three minutes once the
  workflow is warm (the first run also loads the models from disk).
- The output preserves the input image's composition and subject matter while applying the
  requested transformation.