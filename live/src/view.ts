// What part of the map is on screen: a center in meters and pixels per
// meter, with conversions between the two.

export class View {
  constructor(
    public cx: number,
    public cy: number,
    public scale: number,
    public width: number,
    public height: number,
  ) {}

  x(wx: number): number {
    return (wx - this.cx) * this.scale + this.width / 2;
  }

  y(wy: number): number {
    return (wy - this.cy) * this.scale + this.height / 2;
  }

  worldX(sx: number): number {
    return (sx - this.width / 2) / this.scale + this.cx;
  }

  worldY(sy: number): number {
    return (sy - this.height / 2) / this.scale + this.cy;
  }

  /** Whether a box in meters is within `margin` pixels of this view. */
  sees(box: { minX: number; minY: number; maxX: number; maxY: number }, margin: number): boolean {
    return (
      box.maxX >= this.worldX(-margin) &&
      box.minX <= this.worldX(this.width + margin) &&
      box.maxY >= this.worldY(-margin) &&
      box.minY <= this.worldY(this.height + margin)
    );
  }
}
