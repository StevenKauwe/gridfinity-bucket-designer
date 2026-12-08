//! Binary STL → interleaved WebGL position/normal attributes, in one pass.
//! No allocator or third-party dependencies. The browser owns the final GPU
//! array; a fixed scratch window keeps peak WASM memory independent of mesh size.

#![no_std]
use core::arch::wasm32::{f64x2_extract_lane, f64x2_splat, f64x2_sqrt};
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const CAP: usize = 2048;
const RECORD: usize = 50;
const FLOATS: usize = 18;

struct Scratch {
    input: [u8; CAP * RECORD],
    output: [f32; CAP * FLOATS],
    bounds: [f32; 6],
}

// A private, non-shared WASM instance with no imports: JS may access the
// buffers between calls, but cannot re-enter decode_chunk while Rust runs.
static mut SCRATCH: Scratch = Scratch {
    input: [0; CAP * RECORD],
    output: [0.; CAP * FLOATS],
    bounds: [0.; 6],
};
#[unsafe(no_mangle)]
pub extern "C" fn capacity() -> usize {
    CAP
}
#[unsafe(no_mangle)]
pub extern "C" fn input_ptr() -> *mut u8 {
    unsafe { (&raw mut SCRATCH.input).cast() }
}
#[unsafe(no_mangle)]
pub extern "C" fn output_ptr() -> *const f32 {
    unsafe { (&raw const SCRATCH.output).cast() }
}
#[unsafe(no_mangle)]
pub extern "C" fn bounds_ptr() -> *const f32 {
    unsafe { (&raw const SCRATCH.bounds).cast() }
}
#[unsafe(no_mangle)]
pub extern "C" fn decode_chunk(count: usize) -> bool {
    if count == 0 || count > CAP {
        return false;
    }
    // SAFETY: see SCRATCH above. Only this synchronous call creates references.
    let s = unsafe { &mut *(&raw mut SCRATCH) };
    decode(
        &s.input[..count * RECORD],
        &mut s.output[..count * FLOATS],
        &mut s.bounds,
    )
}
fn decode(records: &[u8], output: &mut [f32], bounds: &mut [f32; 6]) -> bool {
    let mut lo = [f32::INFINITY; 3];
    let mut hi = [f32::NEG_INFINITY; 3];
    for (record, dest) in records
        .chunks_exact(RECORD)
        .zip(output.chunks_exact_mut(FLOATS))
    {
        let mut p = [[0f32; 3]; 3];
        // Skip the stored normal: the viewer has always recomputed it from
        // winding, including for generated STLs with stale or zero normals.
        for (vertex, bytes) in p.iter_mut().zip(record[12..48].chunks_exact(12)) {
            for (axis, word) in bytes.chunks_exact(4).enumerate() {
                let x = f32::from_le_bytes(word.try_into().unwrap());
                if !x.is_finite() {
                    return false;
                }
                vertex[axis] = x;
                lo[axis] = lo[axis].min(x);
                hi[axis] = hi[axis].max(x);
            }
        }
        // Match Three's non-indexed computeVertexNormals: f64 cross product
        // (C-B) × (A-B), then its Float32 attribute round-trip before normalization.
        let cb: [f64; 3] = core::array::from_fn(|i| f64::from(p[2][i]) - f64::from(p[1][i]));
        let ab: [f64; 3] = core::array::from_fn(|i| f64::from(p[0][i]) - f64::from(p[1][i]));
        let cross = [
            cb[1] * ab[2] - cb[2] * ab[1],
            cb[2] * ab[0] - cb[0] * ab[2],
            cb[0] * ab[1] - cb[1] * ab[0],
        ]
        .map(|v| f64::from(v as f32));
        // no_std has no scalar f64::sqrt. Ask WASM for IEEE-754 sqrt
        // directly; no JS import or approximation in the hot loop.
        let len = f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(
            cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2],
        )));
        let inv = if len == 0.0 { 1.0 } else { 1.0 / len };
        let normal = cross.map(|v| (v * inv) as f32);
        for (dst, pos) in dest.chunks_exact_mut(6).zip(p) {
            dst[..3].copy_from_slice(&pos);
            dst[3..].copy_from_slice(&normal);
        }
    }
    bounds[..3].copy_from_slice(&lo);
    bounds[3..].copy_from_slice(&hi);
    true
}
