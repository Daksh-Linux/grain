import {env, InferenceSession, Tensor} from "./vendor/people/ort.wasm.min.mjs";

const inputEdge = 192;
const maskEdge = 96;

export function normalizedRgb(rgba){
  const plane = inputEdge * inputEdge;
  if (rgba.length !== 4 * plane) throw new Error("Unexpected image dimensions");
  const rgb = new Float32Array(3 * plane);
  for (let i=0;i<plane;i++){
    rgb[i] = rgba[4*i]/127.5 - 1;
    rgb[plane+i] = rgba[4*i+1]/127.5 - 1;
    rgb[2*plane+i] = rgba[4*i+2]/127.5 - 1;
  }
  return rgb;
}

// Store two alpha levels per byte. The stored selection can render without
// loading the model again and remains small enough to keep in edit history.
export function packPeopleOutput(output){
  if (output.dims.join(",") !== "1,2,192,192" || output.type !== "float32")
    throw new Error("The selection model returned an unexpected shape");
  const plane = inputEdge * inputEdge, values = output.data;
  const bytes = new Uint8Array(maskEdge*maskEdge/2);
  let count = 0;
  for (let y=0;y<maskEdge;y++){
    for (let x=0;x<maskEdge;x++){
      const base = plane + 2*(y*inputEdge+x);
      const probability = (values[base]+values[base+1]+values[base+inputEdge]+values[base+inputEdge+1])/4;
      if (!Number.isFinite(probability)) throw new Error("The selection model returned invalid pixels");
      const alpha = Math.round(15*Math.min(1,Math.max(0,probability)));
      if (alpha >= 8) count++;
      const i = y*maskEdge+x;
      if (i%2) bytes[i>>1] |= alpha;
      else bytes[i>>1] = alpha << 4;
    }
  }
  return {bytes,count};
}

export async function inferPeople(rgba, model){
  // A dedicated worker runs one inference and is then released. The single
  // WASM thread also works when the site lacks cross-origin isolation.
  env.wasm.numThreads = 1;
  env.wasm.wasmPaths = new URL("./vendor/people/",import.meta.url).href;
  env.logLevel = "error";
  const session = await InferenceSession.create(model,{executionProviders:["wasm"]});
  try {
    const input = new Tensor("float32",normalizedRgb(rgba),[1,3,inputEdge,inputEdge]);
    const outputs = await session.run({[session.inputNames[0]]:input});
    return packPeopleOutput(outputs[session.outputNames[0]]);
  } finally { await session.release(); }
}

if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope){
  self.onmessage = async event => {
    try {
      const result = await inferPeople(event.data,new URL("./vendor/people/people.onnx",import.meta.url).href);
      self.postMessage(result,[result.bytes.buffer]);
    } catch (error){
      self.postMessage({error:"People selection could not run on this device. On first use, open Grain online to load the model."});
    }
  };
}
