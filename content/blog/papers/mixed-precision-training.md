---
title: "Mixed Precision Training"
weight: 1
date: 2026-07-11
draft: false
thumbnail: "/images/blog/papers/mixed-precision/defraglain.jpeg"
summary: "Micikevicius et al., 2017 — half-precision weights/activations/gradients with an FP32 master copy and loss scaling."
---

Paper: [Mixed Precision Training](https://arxiv.org/abs/1710.03740)

## Premises of the abstract
By training in [FP16](https://en.wikipedia.org/wiki/Half-precision_floating-point_format) instead of [FP32](https://en.wikipedia.org/wiki/Single-precision_floating-point_format) we can:
1. nearly halve memory requirements
2. speed up arithmetic on new GPUs
3. match FP32 accuracy without changing hyperparameters


## Why is that the case?
To go through the question above I'll look at each claim from two angles: an analytical and an empirical side. For the analytical side we will count bytes for memory halving and look at hardware peak throughput for arithmetic speedup. On the empirical side we will check how these two components change while training and doing inference on a ViT in different precisions and whether mixed precision achieves the same accuracy as FP32.

The overall goal of the paper is to offer an alternative to FP32 that not only tackles the first two bottlenecks (compute, memory) of the time an operation takes ($T_\text{op}$) but also maintains the underlying model accuracy on the downstream task.

$$T_{\text{op}} \approx \max\!\left(\underbrace{\frac{\text{FLOPs}}{\text{Peak FLOP/s}}}_{\text{compute}},\; \underbrace{\frac{\text{Bytes}}{\text{HBM Bandwidth}}}_{\text{memory}},\; \underbrace{T_{\text{launch}}}_{\text{latency}}\right)$$



- **memory**: halving tensor size (`4 → 2` bytes) halves memory footprint (Premise 1), cuts `Bytes` moved in half, and doubles effective cache capacity, giving up to `2×` on memory-bandwidth-bound ops.
- **compute**: helps in two ways, dedicated FP16 hardware on modern GPUs (Tensor Cores, since Volta) drives a large `8×–30×` jump on matrix operations, while standard CUDA cores can also pack two FP16 ops per instruction ([`half2`](https://developer.nvidia.com/blog/mixed-precision-programming-cuda-8/)) for up to `2×` on non-matrix arithmetic where supported.
- **latency**: doesn't help ($T_{\text{launch}}$ stays at `1×`).

## Analytical

### Premise 1: Memory halving
The memory requirements of a model during **inference** are determined by:
- Parameter count ($P$)
- Number of activations ($A$) used for one forward pass; this scales with the batch size and input size

$$M_{infer-fp32} = 4P + 4A$$

while the memory requirements of a model during training are determined by:
- Parameter count ($P$)
- Number of saved activations ($A$) for the backward pass
- Number of gradients ($G$)
- Number of optimizer states ($O$); some optimizers have the same number of states as the model weights ($O = P$) but others like Adam store 2 ($O = 2P$).

$$M_{train-fp32} = 4P + 4A + 4G + 4O$$

where each variable is multiplied by 4 bytes/element as this is the default single-precision ([FP32](https://en.wikipedia.org/wiki/Single-precision_floating-point_format)).

Now, when using the proposed **mixed precision training**, here is how things look:

For **inference** nothing besides the weights and activations changes; both are now stored in FP16:
- Parameter count ($P$), stored in FP16
- Number of activations ($A$) used for one forward pass, also FP16

$$M_{infer-mixed} = 2P + 2A$$

while **training** now needs an FP32 master copy of the weights on top of an FP16 copy used for the forward and backward pass, and optimizer states stay in FP32 since they update that master copy:
- Parameter count ($P$) is stored twice: once in FP16 for compute, once in FP32 as the master copy, so 6 bytes per parameter.
- Number of saved activations ($A$) now as FP16
- Number of gradients ($G$) now as FP16
- Number of optimizer states ($O$) still at FP32

$$M_{train-mixed} = \underbrace{2P}_{\text{FP16 weights}} + \underbrace{4P}_{\text{FP32 master weights}} + \underbrace{2A}_{\text{FP16 activations}} + \underbrace{2G}_{\text{FP16 gradients}} + \underbrace{4O}_{\text{FP32 optimizer states}}$$

For inference, memory requirements halve:

$$\frac{M_{infer-mixed}}{M_{infer-fp32}} = \frac{1}{2}$$

For training, the memory also halves as long as the activations are the thing that dominates the memory footprint. To see this we need to make a couple of simplifications. First, usually $G = P$, since every parameter has exactly one gradient. Let's also define $O = kP$ for an integer $k$ that represents the number of states being tracked by the optimizer. Finally, setting $c = 8 + 4k$ we have:


$$M_{train-fp32} = cP + 4A \qquad M_{train-mixed} = cP + 2A$$

Now, normalizing by the parameter count $P$ we have:

$$\frac{M_{train-mixed}}{M_{train-fp32}} = \frac{c + 2a}{c + 4a}, \quad a = A/P$$

As $a \to 0$, the ratio $\to 1$ so memory requirements stay the same between FP32 and FP16.

As $a \to \infty$, the ratio $\to \dfrac{1}{2}$ so memory requirements halve.

So under normal deep learning training regimes the memory requirements tend to halve!

### Premise 2: Arithmetic speedup

The compute term speedup from the $T_\text{op}$ model above can be verified by looking at the peak FLOP/s of FP32 vs FP16 operations across GPUs. Take a look below:


| GPU \| TFLOP/s | FP32[^fp32] | FP16[^fp16] | Speed up |
|---|---|---|---|
| [V100 SXM2 (Volta, server)](https://images.nvidia.com/content/technologies/volta/pdf/volta-v100-datasheet-update-us-1165301-r5.pdf) | 15.7 | 125 | 8.0× |
| [A100 SXM (Ampere, server)](https://www.nvidia.com/content/dam/en-zz/Solutions/Data-Center/a100/pdf/nvidia-a100-datasheet-nvidia-us-2188504-web.pdf) | 19.5 | 312 | 16.0× |
| [H100 SXM5 (Hopper, server)](https://resources.nvidia.com/en-us-hopper-architecture/nvidia-h100-tensor-c) | 66.9 | 989.4 | 14.8× |
| [B200 (Blackwell, server)](https://www.nvidia.com/en-us/data-center/hgx/)[^hgx] | 75 | 2,250 | 30.0× |
| [Rubin (Rubin, server)](https://www.nvidia.com/en-us/data-center/hgx/)[^hgx] | 130 | 4,000 | 30.8× |
| [RTX 3090 (Ampere, consumer)](https://images.nvidia.com/aem-dam/Solutions/geforce/blackwell/nvidia-rtx-blackwell-gpu-architecture.pdf) | 35.6 | 71.2 | 2.0× |
| [RTX 4090 (Ada Lovelace, consumer)](https://images.nvidia.com/aem-dam/Solutions/geforce/blackwell/nvidia-rtx-blackwell-gpu-architecture.pdf) | 82.6 | 165.2 | 2.0× |
| [RTX 5090 (Blackwell, consumer)](https://images.nvidia.com/aem-dam/Solutions/geforce/blackwell/nvidia-rtx-blackwell-gpu-architecture.pdf) | 104.8 | 209.5 | 2.0× |

[^fp32]: The regular (non-Tensor Core) rate.

[^fp16]: The Tensor Core rate without sparsity, with FP32 accumulation as in the paper's recipe.

[^hgx]: Per-GPU value from NVIDIA's 8-GPU HGX specs, divided by 8 (and by 2 for B200, whose spec is listed with sparsity).

From the table above it's clear that running operations in mixed precision does speed up arithmetic operations!

However, a real model is not a single matrix multiplication — it mixes compute-bound layers (matmuls, convolutions, attention) with memory-bound layers (LayerNorm, softmax, elementwise ops) and kernel launch latency. To evaluate how much of the hardware speedup can survive end-to-end, we can use [Amdahl's law](https://en.wikipedia.org/wiki/Amdahl%27s_law) as our analytical bound.

Suppose a fraction $f \in [0, 1]$ of the active FP32 execution time $T_{\text{fp32}}$ is spent in compute-bound operations, and the remaining fraction $(1 - f)$ is spent in memory-bound operations:

$$T_{\text{fp32}} = f \, T_{\text{fp32}} + (1 - f) \, T_{\text{fp32}}$$

Under mixed precision, compute-bound ops speed up by at most the Tensor Core ratio $s_c$ (for H100 SXM5, $989.4 / 66.9 = 14.8\times$ from the table above), while memory-bound ops move half as many bytes and speed up by at most $s_m = 2\times$. Therefore, the mixed-precision execution time is bounded below by:

$$T_{\text{mixed}} \ge \frac{f \, T_{\text{fp32}}}{s_c} + \frac{(1 - f) \, T_{\text{fp32}}}{s_m}$$

Taking the ratio $S = T_{\text{fp32}} / T_{\text{mixed}}$ gives the end-to-end speedup ceiling:

$$S = \frac{T_{\text{fp32}}}{T_{\text{mixed}}} \le \frac{1}{\dfrac{f}{s_c} + \dfrac{1 - f}{s_m}}$$

Just like in Premise 1, checking the two limits makes the intuition clear:
- As $f \to 0$ (memory-bound model), $S \le 2\times$.
- As $f \to 1$ (pure compute), $S \le s_c$ ($14.8\times$ on H100 SXM5).

And if the GPU sits idle waiting for kernel launches (which stay at $1\times$), the achievable speedup drops even further. We will plug the profiled FP32 compute share $f$ from ViT-S/16 directly into this formula in the empirical section below.

### Premise 3: Match FP32 accuracy with same hyperparams
As for the accuracy claim, this is something that needs to be run experimentally. So it will be developed in a later section.

## Empirical

The setup for the experiments is as follows: single NVIDIA H100 (80 GiB) via [Modal](https://modal.com) using PyTorch 2.9. Since the H100 is a Hopper GPU, TF32 is explicitly disabled (`"ieee"`) so the FP32 baseline runs in true IEEE FP32 (matching the 66.9 TFLOP/s column in the table above) rather than using Tensor Cores. The model chosen is ViT-S/16 (~21.7M parameters), comparing three setups: `fp32`, PyTorch's `autocast`, and the `paper` recipe (FP16 model + FP32 master weights + dynamic loss scaling).

### Premise 1: Memory halving

From the byte-counting above, we have two concrete predictions to test: inference memory should drop by $\frac{1}{2}$, and training memory should follow $\frac{c + 2a}{c + 4a} \to \frac{1}{2}$ as batch size grows. To measure this across `fp32`, `autocast`, and `paper`, I run one unmeasured warmup step at each batch size so lazily allocated buffers (like cuBLAS workspaces and Adam states) are already in place, reset PyTorch's peak tracker, and record steady-state `torch.cuda.max_memory_allocated()` while verifying there is no memory leak between steps via `before == after`.

```python
step()  # warmup: initialize cuBLAS workspaces and Adam states.
torch.cuda.synchronize()

torch.cuda.reset_peak_memory_stats()
before = torch.cuda.memory_allocated()

step()
torch.cuda.synchronize()

peak = torch.cuda.max_memory_allocated()
after = torch.cuda.memory_allocated()
assert before == after
```

#### Inference

Sweeping batch sizes from $2^4 = 16$ up to $2^{11} = 2048$:

<img src="/images/blog/papers/mixed-precision/memory_infer-light.png" alt="Inference peak GPU memory in GiB and memory ratio relative to FP32 across batch sizes 16 to 2048 on H100" class="only-light">
<img src="/images/blog/papers/mixed-precision/memory_infer-dark.png" alt="Inference peak GPU memory in GiB and memory ratio relative to FP32 across batch sizes 16 to 2048 on H100" class="only-dark">

At large batch sizes, `paper` halves peak inference memory: at `bs = 2048`, `fp32` uses `7.61 GiB` while `paper` uses `3.82 GiB` (`0.502×`). PyTorch's `autocast`, however, never gets to half, it only reaches `5.34 GiB` (`0.702×`), and at small batches (`bs = 16, 32`) it uses *more* memory than `fp32`.

Breaking each bar down into weights, input batch, cuBLAS workspace, and activations shows that at low batch sizes model weights and cuBLAS workspace distort the results as they dominate the memory footprint. At large batch sizes activations dominate the memory footprint, bringing the ratio closer to $\frac{1}{2}$.

<img src="/images/blog/papers/mixed-precision/memory_infer_breakdown-light.png" alt="Stacked inference GPU memory breakdown into weights, input batch, cuBLAS workspace, and activations at batch sizes 16 and 2048" class="only-light">
<img src="/images/blog/papers/mixed-precision/memory_infer_breakdown-dark.png" alt="Stacked inference GPU memory breakdown into weights, input batch, cuBLAS workspace, and activations at batch sizes 16 and 2048" class="only-dark">

#### Training

Next is training with AdamW ($c = 16$), sweeping from `bs = 16` up past the 80 GiB H100 ceiling (`bs = 3072`):

<img src="/images/blog/papers/mixed-precision/memory_train-light.png" alt="Training peak GPU memory in GiB with OOM limits and memory ratio relative to FP32 overlaid with the analytical curve (c + 2a)/(c + 4a)" class="only-light">
<img src="/images/blog/papers/mixed-precision/memory_train-dark.png" alt="Training peak GPU memory in GiB with OOM limits and memory ratio relative to FP32 overlaid with the analytical curve (c + 2a)/(c + 4a)" class="only-dark">

From the plots, two things stand out immediately: `paper` halves peak memory once activations dominate, closely tracking the analytical curve $\frac{c + 2a}{c + 4a}$ down to $\frac{1}{2}$ and as a direct consequence it fits roughly 2× the batch size before running out of VRAM (`fp32` OOMs at `1536`, `autocast` at `2560`, and `paper` at `3072`). Just like in inference, `autocast` flattens out above $\frac{1}{2}$ (around `0.58×`).

Breaking the memory down at `bs = 16` and `bs = 1024` shows the same story as inference: at small batch sizes, static state (weights, FP32 masters, Adam states, and workspace) is a visible chunk of the bar, keeping the ratio above $\frac{1}{2}$. By `bs = 1024`, activations and gradients completely dominate the bar, so the empirical results line up with the analytical limit.

<img src="/images/blog/papers/mixed-precision/memory_train_breakdown-light.png" alt="Stacked training GPU memory breakdown into weights, FP32 masters, Adam states, workspace plus input, and activations plus gradients at batch sizes 16 and 1024" class="only-light">
<img src="/images/blog/papers/mixed-precision/memory_train_breakdown-dark.png" alt="Stacked training GPU memory breakdown into weights, FP32 masters, Adam states, workspace plus input, and activations plus gradients at batch sizes 16 and 1024" class="only-dark">

#### Premise conclusion
So as the analytical results showed we can conclude that:

As $a \to 0$, the ratio $\to 1$ so memory requirements stay the same between FP32 and FP16.

As $a \to \infty$, the ratio $\to \dfrac{1}{2}$ so memory requirements halve.

And that at inference the memory savings also converges to $\dfrac{1}{2}$


### Premise 2: Arithmetic speedup

To measure how much of the analytical compute and memory speedups reach a real model, I timed each step with CUDA events after warmup and ran every timing experiment across **3 parallel H100 containers**, plotting the median with a min–max shaded band to capture cloud host variance.

#### Raw hardware microbenchmarks

First, let's check how mixed precision behaves on simple operations: square matrix multiplication (`A @ B`) for compute, and vector addition (`x + y`) for HBM3 bandwidth. For vector addition, `out = x + y` reads two tensors and writes one (`3 × N × elem_size` bytes). An H100 SXM5 has a **`50 MB` L2 cache** ([NVIDIA Hopper Architecture In-Depth](https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/)), so sweeping `N` from `16M` (`96 MiB ≈ 101 MB` in FP16, `~2×` L2) to `128M` (`768 MiB ≈ 805 MB` in FP16, `>16×` L2) forces the tensors to stream from HBM3 instead of fitting in L2.

<img src="/images/blog/papers/mixed-precision/speed_microbench-light.png" alt="Square GEMM throughput in TFLOP/s and elementwise add throughput in G elem/s for IEEE FP32 vs FP16 across 3 H100 containers" class="only-light">
<img src="/images/blog/papers/mixed-precision/speed_microbench-dark.png" alt="Square GEMM throughput in TFLOP/s and elementwise add throughput in G elem/s for IEEE FP32 vs FP16 across 3 H100 containers" class="only-dark">

Both limits show up:
- Square GEMM goes to **`14.6×`** at `N = 4096` (`755` vs `52 TFLOP/s`), closely matching the **`14.8×`** H100 SXM5 datasheet ratio (`989.4 / 66.9 TFLOP/s`). 
- Elementwise addition hits **`1.99×`** element throughput at `128M` elements. Computing achieved bandwidth directly as `3 × 128M × elem_size / time` gives **`3,014 GB/s`** in FP16 and **`3,025 GB/s`** in `FP32`, both saturating **`~90%`** of the H100 SXM5's **`3.35 TB/s`** HBM3 peak ([NVIDIA H100 datasheet](https://resources.nvidia.com/en-us-hopper-architecture/nvidia-h100-tensor-c)). Because both dtypes hit that same `~3.0 TB/s` ceiling while FP16 moves half as many bytes per element, FP16 processes nearly `2×` as many elements per second.

#### End-to-end ViT-S/16 throughput

Next is the same batch-size sweep on ViT-S/16 for inference and training. To compare the measured speedups against the Amdahl bound derived in the analytical section, the right plots overlay a dashed ceiling computed by plugging the profiled `bs = 128` FP32 compute fraction $f$ ($f = 0.913$ for inference and $f = 0.863$ for training, measured in the profiler breakdown below where FP32 launch idle is under `1%`) into $\frac{1}{f/14.8 + (1-f)/2}$.

<img src="/images/blog/papers/mixed-precision/speed_infer-light.png" alt="ViT-S/16 inference throughput in images/s and speedup vs FP32 across batch sizes 16 to 2048 with Amdahl ceiling" class="only-light">
<img src="/images/blog/papers/mixed-precision/speed_infer-dark.png" alt="ViT-S/16 inference throughput in images/s and speedup vs FP32 across batch sizes 16 to 2048 with Amdahl ceiling" class="only-dark">

In inference, `paper` reaches roughly **`5.5×`** throughput over `fp32` once the batch size saturates the GPU, while `autocast` plateaus around **`4.5×`**. Neither approaches the H100's **`14.8×`** peak compute ratio (`989.4 / 66.9 TFLOP/s`), and both stay cleanly below the dashed **`9.50×`** Amdahl ceiling obtained from the profiled FP32 inference compute share ($f = 91.3\%$: $\frac{1}{0.9127/14.8 + 0.0873/2} = 9.50\times$).

<img src="/images/blog/papers/mixed-precision/speed_train-light.png" alt="ViT-S/16 training throughput in images/s and speedup vs FP32 across batch sizes 16 to 2048 with Amdahl ceiling and FP32 OOM mark" class="only-light">
<img src="/images/blog/papers/mixed-precision/speed_train-dark.png" alt="ViT-S/16 training throughput in images/s and speedup vs FP32 across batch sizes 16 to 2048 with Amdahl ceiling and FP32 OOM mark" class="only-dark">

Training shows a similar pattern, except for small batches: at `bs = 16`, `autocast` is slightly *slower* than `fp32`. At `bs = 1024` (the largest batch where `fp32` fits), `paper` hits **`5.2×`** and `autocast` hits **`4.4×`**, both below the dashed **`7.90×`** Amdahl ceiling from the profiled FP32 training compute share ($f = 86.3\%$: $\frac{1}{0.8634/14.8 + 0.1366/2} = 7.90\times$).

#### Profiler breakdown and Amdahl's law

To measure the compute fractions $f$ used in the Amdahl ceilings above (`91.3%` in inference, `86.3%` in training at `bs = 128`) and see where the remaining step time goes, I captured Chrome traces (`torch.profiler`) at `bs = 16` and `bs = 128` and grouped every GPU kernel into categories alongside GPU idle time (time between kernels while waiting on Python launches).

<img src="/images/blog/papers/mixed-precision/speed_profile-light.png" alt="Stacked per-step training GPU time breakdown into GEMM+Conv, SDPA, Norm+Softmax, Elementwise, Optimizer/AMP, and GPU idle launch time at bs=16 and bs=128" class="only-light">
<img src="/images/blog/papers/mixed-precision/speed_profile-dark.png" alt="Stacked per-step training GPU time breakdown into GEMM+Conv, SDPA, Norm+Softmax, Elementwise, Optimizer/AMP, and GPU idle launch time at bs=16 and bs=128" class="only-dark">

From the above we see:
- At **`bs = 16`**, FP16 shrinks the GPU work so much that **most of the bar is `GPU idle (launch)`**, leaving the step bottlenecked by the CPU. Both `autocast` (`23.8 ms`) and `paper` (`18.4 ms`) actually end up *slower* than `fp32` (`17.5 ms`) because mixed precision dispatches more CPU ops and GPU kernels per step (for GradScaler, dynamic casts, and master weight updates), and `torch.profiler` adds CPU overhead to each one (which is why `paper` crosses above `fp32` here even though it was slightly faster unprofiled).
- At **`bs = 128`**, GPU idle nearly disappears. It is also clear that `Norm + Softmax` and `Elementwise` take up a huge share of the remaining step (which is expected, as they are memory-bound ops).

#### Premise conclusion

Mixed precision clearly speeds up a real ViT-S/16 (`~5.5×` in inference, `~5.2×` in training), though nowhere near the H100's `14.8×` peak hardware ratio. Part of that gap is Amdahl's law, non-matmul ops like LayerNorm, softmax, and elementwise/cast kernels cap the best-case speedup at `9.50×` (inference) and `7.90×` (training). The rest of the drop comes from lower FP16 Tensor Core utilization on ViT-S/16's relatively small matrices, non-matmul ops not hitting the full `2×` bandwidth gain, and the remaining kernel launch overhead.

### Premise 3: Match FP32 accuracy with same hyperparams

To test whether mixed precision matches FP32 without changing any hyperparameters, I trained ViT-S/16 from scratch on [Imagenette](https://github.com/fastai/imagenette) (320px, 10 classes, 9,469 train / 3,925 val images) for 150 epochs across 3 seeds (44, 444, 4444). For each seed, all three modes (`FP32`, `autocast`, and `paper`) start from identical initial FP32 weights, see the exact same batch order and data augmentations, and use the same hyperparameters: fused AdamW (`lr = 3e-4`, `wd = 0.05`, `batch_size = 128`), 8-epoch linear warmup followed by cosine decay, and `label_smoothing = 0.1`.

#### Training accuracy and scaling dynamics

<img src="/images/blog/papers/mixed-precision/accuracy_train-light.png" alt="ViT-S/16 training loss and validation accuracy over 150 epochs on Imagenette across 3 seeds comparing FP32, Autocast, and Paper recipe (light theme)" class="only-light">
<img src="/images/blog/papers/mixed-precision/accuracy_train-dark.png" alt="ViT-S/16 training loss and validation accuracy over 150 epochs on Imagenette across 3 seeds comparing FP32, Autocast, and Paper recipe (dark theme)" class="only-dark">

Across all 150 epochs, the training loss and validation accuracy curves follow each other closely for each of the precision strategies. By epoch 150 all three setups finish within 0.15 percentage points of each other:

| Precision | Final val acc | Best val acc | Skipped steps (% over total)|
|---|---:|---:|---:|
| FP32 | 79.35% ± 0.25% | 79.75% ± 0.25% | 0 |
| Autocast | 79.37% ± 0.42% | 79.72% ± 0.21% | 2 (0.02%) |
| Paper recipe | 79.45% ± 0.24% | 79.78% ± 0.29% | 2 (0.02%) |


Looking at the gradient norm and dynamic loss scale shows that the training on all strategies is stable.

<img src="/images/blog/papers/mixed-precision/accuracy_dynamics-light.png" alt="Mean finite L2 gradient norm across 3 seeds and dynamic GradScaler loss scale with overflow-skip markers over 150 epochs on Imagenette (light theme)" class="only-light">
<img src="/images/blog/papers/mixed-precision/accuracy_dynamics-dark.png" alt="Mean finite L2 gradient norm across 3 seeds and dynamic GradScaler loss scale with overflow-skip markers over 150 epochs on Imagenette (dark theme)" class="only-dark">

- **Gradient norms:** `FP32`, `autocast`, and `paper` have the same global L2 gradient-norm curve throughout training.
- **Dynamic loss scaling:** `GradScaler` starts at 65,536 (64k) and scales up to 262k–524k as gradients get smaller. Across all optimizer steps per run, every `FP16` run has 2 skipped steps (0.02%), cuts the scale in half, and continues without any loss spike or divergence.

#### Inference precision check

Finally, to check whether `FP16` preserves `FP32` learnt probability distribution at inference time, I loaded the 3 trained `FP32` checkpoints and evaluated each on all 3,925 Imagenette validation images in FP32, autocast, and paper (pure FP16 weights and activations):

| Inference precision | Val accuracy | Top-1 agreement vs FP32 | Disagreements (/ 3,925) | Mean \|Δlogit\| | Max \|Δlogit\| |
|---|---:|---:|---:|---:|---:|
| FP32 | 79.35% | 100.00% | 0 | 0.0000 | 0.0000 |
| Autocast | 79.36% | 99.97% | 1–2 | 0.00044 | 0.0195 |
| Paper recipe (FP16) | 79.37% | 99.97% | 1 | 0.00055 | 0.0185 |

Both autocast and `FP16` (`paper`) match `FP32` validation accuracy with 99.97% top-1 prediction agreement, flipping only 1–2 images out of 3,925, with mean absolute logit differences around 5×10⁻⁴.

#### Premise conclusion

Premise 3 holds, both `paper` and `autocast` match `FP32` validation accuracy and optimization dynamics on ViT-S/16 + Imagenette with zero hyperparameter changes, and `FP16` inference preserves the trained `FP32` checkpoints (99.97% top-1 agreement).

