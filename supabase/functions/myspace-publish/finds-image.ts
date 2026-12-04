import { ImageMagick, initializeImageMagick, MagickFormat, ColorSpace, MagickReadSettings } from 'npm:@imagemagick/magick-wasm@0.0.46';

let initialization: Promise<void> | undefined;

export async function webpToJpeg(bytes: Uint8Array): Promise<Uint8Array> {
  initialization ??= Deno.readFile(
    new URL('x86/magick.wasm', import.meta.resolve('npm:@imagemagick/magick-wasm@0.0.46')),
  ).then(initializeImageMagick);
  await initialization;
  return ImageMagick.read(bytes, image => {
    image.quality = 90;
    return image.write(MagickFormat.Jpeg, data => new Uint8Array(data));
  });
}

/** Normalize editorial campaign media for Telegram without cropping or enlarging. */
export async function telegramJpeg(bytes: Uint8Array): Promise<Uint8Array> {
  initialization ??= Deno.readFile(
    new URL('x86/magick.wasm', import.meta.resolve('npm:@imagemagick/magick-wasm@0.0.46')),
  ).then(initializeImageMagick);
  await initialization;
  const settings=new MagickReadSettings();
  settings.setDefine('jpeg:size','1024x1024');
  return ImageMagick.read(bytes, settings, image => {
    image.autoOrient();
    if (!image.width || !image.height || Math.max(image.width,image.height)/Math.min(image.width,image.height)>20) throw Error('media_format_invalid');
    const scale=Math.min(1,2048/Math.max(image.width,image.height));
    if(scale<1) image.sample(Math.max(1,Math.floor(image.width*scale)),Math.max(1,Math.floor(image.height*scale)));
    if(image.width+image.height>10000||Math.max(image.width,image.height)/Math.min(image.width,image.height)>20) throw Error('media_format_invalid');
    image.colorSpace=ColorSpace.sRGB;
    image.strip();
    image.quality=88;
    return image.write(MagickFormat.Jpeg, data => new Uint8Array(data));
  });
}
