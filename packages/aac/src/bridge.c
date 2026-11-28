// The C side of the AAC fallback decoder: a thin wrapper around FFmpeg's
// native AAC decoder (libavcodec, LGPL 2.1), compiled to WebAssembly by
// scripts/build.sh. The JavaScript side is src/decoder.ts.

#include <emscripten.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "libavcodec/avcodec.h"
#include "libavutil/channel_layout.h"
#include "libavutil/mem.h"

typedef struct {
  AVCodecContext *codec_ctx;
  AVPacket *packet;
  AVFrame *frame;
} Decoder;

// extradata is the AudioSpecificConfig (the decoder config's description),
// or NULL for ADTS streams, which carry their config in every frame.
EMSCRIPTEN_KEEPALIVE
Decoder *aac_open(const uint8_t *extradata, int extradata_size, int sample_rate, int channels) {
  const AVCodec *codec = avcodec_find_decoder(AV_CODEC_ID_AAC);
  if (!codec) return NULL;
  AVCodecContext *c = avcodec_alloc_context3(codec);
  if (!c) return NULL;
  c->sample_rate = sample_rate;
  av_channel_layout_default(&c->ch_layout, channels);
  if (extradata && extradata_size > 0) {
    c->extradata = av_mallocz(extradata_size + AV_INPUT_BUFFER_PADDING_SIZE);
    if (!c->extradata) { avcodec_free_context(&c); return NULL; }
    memcpy(c->extradata, extradata, extradata_size);
    c->extradata_size = extradata_size;
  }
  if (avcodec_open2(c, codec, NULL) < 0) { avcodec_free_context(&c); return NULL; }
  Decoder *d = malloc(sizeof(Decoder));
  if (!d) { avcodec_free_context(&c); return NULL; }
  d->codec_ctx = c;
  d->packet = av_packet_alloc();
  d->frame = av_frame_alloc();
  if (!d->packet || !d->frame) {
    av_packet_free(&d->packet);
    av_frame_free(&d->frame);
    avcodec_free_context(&c);
    free(d);
    return NULL;
  }
  return d;
}

// Returns a buffer of `size` bytes to copy the next packet into.
EMSCRIPTEN_KEEPALIVE
uint8_t *aac_packet_buffer(Decoder *d, int size) {
  if (av_new_packet(d->packet, size) < 0) return NULL;
  return d->packet->data;
}

EMSCRIPTEN_KEEPALIVE
int aac_send(Decoder *d) {
  int ret = avcodec_send_packet(d->codec_ctx, d->packet);
  av_packet_unref(d->packet);
  return ret;
}

EMSCRIPTEN_KEEPALIVE
int aac_send_flush(Decoder *d) { return avcodec_send_packet(d->codec_ctx, NULL); }

// 1 when a frame is ready (read it with the getters below), 0 when the
// decoder needs more input, negative on error. Call until it returns 0.
EMSCRIPTEN_KEEPALIVE
int aac_receive(Decoder *d) {
  int ret = avcodec_receive_frame(d->codec_ctx, d->frame);
  if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF) return 0;
  return ret < 0 ? ret : 1;
}

EMSCRIPTEN_KEEPALIVE int aac_format(Decoder *d) { return d->frame->format; }
EMSCRIPTEN_KEEPALIVE int aac_channels(Decoder *d) { return d->frame->ch_layout.nb_channels; }
EMSCRIPTEN_KEEPALIVE int aac_sample_rate(Decoder *d) { return d->frame->sample_rate; }
EMSCRIPTEN_KEEPALIVE int aac_frames(Decoder *d) { return d->frame->nb_samples; }
EMSCRIPTEN_KEEPALIVE uint8_t *aac_plane(Decoder *d, int plane) { return d->frame->extended_data[plane]; }

EMSCRIPTEN_KEEPALIVE
void aac_reset(Decoder *d) { avcodec_flush_buffers(d->codec_ctx); }

EMSCRIPTEN_KEEPALIVE
void aac_close(Decoder *d) {
  av_frame_free(&d->frame);
  av_packet_free(&d->packet);
  avcodec_free_context(&d->codec_ctx);
  free(d);
}
