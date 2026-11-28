/** Compress common still images in the browser; preserve formats which may be animated. */
export async function compressUploadImage(file: File): Promise<File> {
  if (file.size > 20 * 1024 * 1024) throw new Error('原图不能超过 20MB。');
  if (!['image/png', 'image/jpeg'].includes(file.type) || !('createImageBitmap' in window)) {
    if (file.size > 5 * 1024 * 1024) throw new Error('图片不能超过 5MB。');
    return file;
  }
  const image = await createImageBitmap(file);
  try {
    if (image.width * image.height > 40_000_000) throw new Error('图片尺寸过大，请先缩小后上传。');
    const ratio = Math.min(1, 1600 / image.width, 1600 / image.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * ratio));
    canvas.height = Math.max(1, Math.round(image.height * ratio));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法处理图片。');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.82));
    if (!blob || blob.size >= file.size) {
      if (file.size > 5 * 1024 * 1024) throw new Error('压缩后图片仍超过 5MB，请先缩小图片。');
      return file;
    }
    if (blob.size > 5 * 1024 * 1024) throw new Error('压缩后图片仍超过 5MB。');
    return new File([blob], `${file.name.replace(/\.[^.]+$/, '')}.webp`, { type: blob.type });
  } finally { image.close(); }
}
