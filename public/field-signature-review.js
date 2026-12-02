for (const canvas of document.querySelectorAll('[data-field-signature]')) {
  const ctx = canvas.getContext('2d');
  const strokes = JSON.parse(canvas.dataset.fieldSignature);
  ctx.strokeStyle = '#183247';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  for (const points of strokes) {
    ctx.beginPath();
    for (const [index, point] of points.entries()) {
      const x = point[0] * canvas.width / 1000;
      const y = point[1] * canvas.height / 1000;
      if (index === 0) ctx.moveTo(x,y);
      else ctx.lineTo(x,y);
    }
    ctx.stroke();
  }
}
