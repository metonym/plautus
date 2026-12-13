// Native pixel diff for parity rows: the same comparison
// `compareImages` makes in TypeScript, as one C loop over
// RGBA bytes, loaded in-process through Bun FFI. Each
// pixel composites over an opaque background first, in
// the same integer rounding as the TypeScript loop; a
// pixel differs when its largest RGB channel difference
// passes the tolerance. Trim and mask
// rects leave the counts exactly as the TypeScript loop
// leaves them, so share and mean match by construction.
//
// Masks arrive as doubles, four per rect (x, y, w, h), so a
// fractional bound compares as the TypeScript check does.
// The overlap width and height bound the loop; each image
// strides by its own width.
//
// The same library unfilters PNG rows for the decoder
// (`parity_unfilter`, below), byte for byte as the TypeScript
// unfilter does.

#include <stddef.h>
#include <string.h>

static inline long long over(long long c, long long a, long long bg) {
    if (a == 255) return c;
    return (c * a + bg * (255 - a) + 127) / 255;
}

long long parity_diff(const unsigned char *a, const unsigned char *b,
    long long aw, long long ah, long long bw, long long bh,
    long long w, long long h,
    double tolerance, double trim,
    long long bgR, long long bgG, long long bgB,
    const double *masks, long long maskCount,
    long long *out_total, long long *out_compared) {
    double x0 = trim != 0 && trim == trim
        ? (trim < w / 2 ? trim : (double)(w / 2)) : 0;
    double y0 = trim != 0 && trim == trim
        ? (trim < h / 2 ? trim : (double)(h / 2)) : 0;
    long long differing = 0;
    long long total = 0;
    long long compared = 0;
    for (long long y = 0; y < h; y++) {
        for (long long x = 0; x < w; x++) {
            if (x < x0 || y < y0 || x >= w - x0 || y >= h - y0) continue;
            int masked = 0;
            for (long long m = 0; m < maskCount; m++) {
                double rx = masks[m * 4];
                double ry = masks[m * 4 + 1];
                double rw = masks[m * 4 + 2];
                double rh = masks[m * 4 + 3];
                if (x >= rx && x < rx + rw && y >= ry && y < ry + rh) {
                    masked = 1;
                    break;
                }
            }
            if (masked) continue;
            long long ai = (y * aw + x) * 4;
            long long bi = (y * bw + x) * 4;
            long long aa = a[ai + 3];
            long long ba = b[bi + 3];
            long long dr = over(a[ai], aa, bgR) - over(b[bi], ba, bgR);
            if (dr < 0) dr = -dr;
            long long dg = over(a[ai + 1], aa, bgG) - over(b[bi + 1], ba, bgG);
            if (dg < 0) dg = -dg;
            long long db = over(a[ai + 2], aa, bgB) - over(b[bi + 2], ba, bgB);
            if (db < 0) db = -db;
            long long d = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);
            total += d;
            if ((double)d > tolerance) differing++;
            compared++;
        }
    }
    *out_total = total;
    *out_compared = compared;
    return differing;
}

// PNG row unfiltering for the decoder: `raw` is the inflated
// stream, each row a filter byte then `rowBytes` bytes; `out` gets
// the rows without their filter bytes. `bpp` is bytes per pixel,
// the distance to the left neighbor. The first row's up neighbor
// is zero, so Up there is None and Paeth is Sub. Returns -1 when
// every row decoded, else the first filter byte past 4.
static inline unsigned char paeth(int a, int b, int c) {
    int pa = b - c;
    int pb = a - c;
    int pc = pa + pb;
    if (pa < 0) pa = -pa;
    if (pb < 0) pb = -pb;
    if (pc < 0) pc = -pc;
    return (unsigned char)(pa <= pb && pa <= pc ? a : (pb <= pc ? b : c));
}

long long parity_unfilter(const unsigned char *raw, unsigned char *out,
    long long height, long long rowBytes, long long bpp) {
    for (long long y = 0; y < height; y++) {
        const unsigned char *src = raw + y * (rowBytes + 1) + 1;
        unsigned char filter = src[-1];
        unsigned char *row = out + y * rowBytes;
        const unsigned char *up = y > 0 ? row - rowBytes : NULL;
        long long head = bpp < rowBytes ? bpp : rowBytes;
        long long i;
        switch (filter) {
        case 0:
            memcpy(row, src, (size_t)rowBytes);
            break;
        case 1:
            memcpy(row, src, (size_t)head);
            for (i = head; i < rowBytes; i++)
                row[i] = (unsigned char)(src[i] + row[i - bpp]);
            break;
        case 2:
            if (up == NULL) {
                memcpy(row, src, (size_t)rowBytes);
                break;
            }
            for (i = 0; i < rowBytes; i++)
                row[i] = (unsigned char)(src[i] + up[i]);
            break;
        case 3:
            if (up == NULL) {
                memcpy(row, src, (size_t)head);
                for (i = head; i < rowBytes; i++)
                    row[i] = (unsigned char)(src[i] + (row[i - bpp] >> 1));
                break;
            }
            for (i = 0; i < head; i++)
                row[i] = (unsigned char)(src[i] + (up[i] >> 1));
            for (i = head; i < rowBytes; i++)
                row[i] = (unsigned char)(src[i] + ((row[i - bpp] + up[i]) >> 1));
            break;
        case 4:
            if (up == NULL) {
                memcpy(row, src, (size_t)head);
                for (i = head; i < rowBytes; i++)
                    row[i] = (unsigned char)(src[i] + row[i - bpp]);
                break;
            }
            for (i = 0; i < head; i++)
                row[i] = (unsigned char)(src[i] + up[i]);
            for (i = head; i < rowBytes; i++)
                row[i] = (unsigned char)(src[i]
                    + paeth(row[i - bpp], up[i], up[i - bpp]));
            break;
        default:
            return filter;
        }
    }
    return -1;
}
