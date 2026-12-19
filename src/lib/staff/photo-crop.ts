/** The centered square of an image, scaled down to at most `maxSide` pixels. */
export function squareCrop(width: number, height: number, maxSide = 512) {
  const side = Math.min(width, height);
  return { sx: Math.round((width - side) / 2), sy: Math.round((height - side) / 2), side, out: Math.min(side, maxSide) };
}

export const largestPhotoInputBytes = 20 * 1024 * 1024;

/**
 * Re-draws a chosen photo as a square JPEG in the browser before it is uploaded. Drawing to a canvas
 * keeps only the pixels, so the camera's metadata (including where the photo was taken) never leaves
 * the device.
 */
export async function squareProfilePhoto(file: File, maxSide = 512): Promise<File> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const crop = squareCrop(bitmap.width, bitmap.height, maxSide);
    if (crop.side < 96) throw new Error("Choose a photo at least 96 pixels wide and tall.");
    const canvas = document.createElement("canvas");
    canvas.width = crop.out;
    canvas.height = crop.out;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser could not prepare the photo.");
    context.drawImage(bitmap, crop.sx, crop.sy, crop.side, crop.side, 0, 0, crop.out, crop.out);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    if (!blob) throw new Error("This browser could not prepare the photo.");
    return new File([blob], "profile-photo.jpg", { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}
