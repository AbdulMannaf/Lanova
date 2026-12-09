// Types for the parts of UTIF used by the TIFF preview.
declare module 'utif' {
  interface IFD { width: number; height: number; [tag: string]: unknown }
  const UTIF: { decode(buf: ArrayBuffer): IFD[]; decodeImage(buf: ArrayBuffer, ifd: IFD): void; toRGBA8(ifd: IFD): Uint8Array };
  export default UTIF;
}
