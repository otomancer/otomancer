import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusesImage } from '../src/llm/http.ts';

test('refusesImage: a model without image input', () => {
  for (const message of [
    'This model does not support image input.',
    'Invalid content type. image_url is only supported by certain models.',
    'No endpoints found that support image input',
    'this model is missing data required for image input',
    'image input is not supported - hint: provide the mmproj file',
    'Image input modality is not enabled for models/x',
    'The model is not multimodal',
    'This model does not support vision',
  ]) {
    assert.equal(refusesImage(message), true, message);
  }
});

test('refusesImage: an image or a model that is faulty in some other way is not a missing capability', () => {
  for (const message of [
    'image exceeds 5 MB maximum: 7340032 bytes > 5242880 bytes',
    'image_too_large',
    'unsupported_image_format',
    'Invalid image URL',
    'Could not process image',
    'Image does not match the provided media type image/png',
    'Failed to decode image',
    'image_not_found',
    'The model `llama-3.2-11b-vision-preview` has been decommissioned',
    'The model `gpt-image-1` does not exist',
    'Quota exceeded for image input tokens',
    'Overloaded: image processing capacity',
    'Internal server error',
  ]) {
    assert.equal(refusesImage(message), false, message);
  }
});

test('refusesImage: a rejected schema that names the image field is a schema problem', () => {
  for (const message of [
    "Invalid schema for response_format 'patch': In context=('properties', 'imageReading'), 'minLength' is not permitted.",
    'output_config.format.schema: property imageReading is not supported',
    'Invalid JSON schema: imageReading',
    'Unknown name "response_schema": imageReading',
  ]) {
    assert.equal(refusesImage(message), false, message);
  }
});
