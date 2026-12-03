(() => {
  async function jpegWithoutMetadata(blob) {
    const bytes = new DataView(await blob.arrayBuffer());
    const kept = [blob.slice(0, 2)];
    for (let offset = 2; offset + 4 <= bytes.byteLength;) {
      const marker = bytes.getUint16(offset);
      const length = bytes.getUint16(offset + 2);
      const end = offset + 2 + length;
      if (marker === 0xffda) {
        kept.push(blob.slice(offset));
        return new Blob(kept, { type: 'image/jpeg' });
      }
      if (length < 2 || end > bytes.byteLength) break;
      // Remove EXIF, GPS, and other APP/comment metadata before uploading.
      if ((marker < 0xffe0 || marker > 0xffef) && marker !== 0xfffe) kept.push(blob.slice(offset, end));
      offset = end;
    }
    throw new Error('Could not prepare that JPEG photo.');
  }

  async function jpegBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
  }

  async function compressedJpeg(file) {
    const blobUrl = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = blobUrl;
      await image.decode();
      const canvas = document.createElement('canvas');
      let scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight));
      const context = canvas.getContext('2d', { alpha: false });
      for (const quality of [0.8, 0.65, 0.5, 0.35, 0.2]) {
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (blob?.size <= 250000) {
          const clean = await jpegWithoutMetadata(blob);
          if (clean.size <= 250000) return jpegBase64(clean);
        }
        scale *= 0.8;
      }
      throw new Error('The photo could not be compressed.');
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  window.srcaPhotoUpload = { compressedJpeg };
})();
