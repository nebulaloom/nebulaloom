#import <AppKit/AppKit.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreImage/CoreImage.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <UserNotifications/UserNotifications.h>
#import <stdatomic.h>
#import <stdint.h>
#import <stdlib.h>
#import <string.h>
#import <unistd.h>

typedef void (*NebulaLoomVideoCallback)(const char *base64_jpeg, int width, int height);
typedef void (*NebulaLoomAudioCallback)(const char *base64_pcm16, int sample_rate, int channels);
typedef void (*NebulaLoomStopCallback)(const char *reason);

static char *ol_strdup_nsstring(NSString *str) {
  if (!str) return strdup("");
  const char *utf8 = [str UTF8String];
  return utf8 ? strdup(utf8) : strdup("");
}

static NSString *ol_cgimage_to_jpeg_data_url(CGImageRef cgImage, double quality) {
  if (!cgImage) return @"";
  NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:cgImage];
  if (!rep) return @"";
  NSData *jpegData = [rep representationUsingType:NSBitmapImageFileTypeJPEG
                                       properties:@{
                                         NSImageCompressionFactor : @(quality)
                                       }];
  if (!jpegData || jpegData.length == 0) return @"";
  NSString *b64 = [jpegData base64EncodedStringWithOptions:0];
  return b64 ? [@"data:image/jpeg;base64," stringByAppendingString:b64] : @"";
}

bool nebulaloom_sc_check_permission(void) {
  return CGPreflightScreenCaptureAccess();
}

bool nebulaloom_sc_request_permission(void) {
  return CGRequestScreenCaptureAccess();
}

bool nebulaloom_sc_supports_system_audio(void) {
  if (@available(macOS 13.0, *)) {
    return true;
  }
  return false;
}

void nebulaloom_sc_free_string(char *ptr) {
  if (ptr) free(ptr);
}

static char *ol_json_string(NSDictionary *dict) {
  NSError *err = nil;
  NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:0 error:&err];
  if (!data || err) {
    return strdup("{\"supported\":true,\"hasPermission\":false,\"sources\":[]}");
  }
  NSString *str = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  return ol_strdup_nsstring(str);
}

char *nebulaloom_sc_list_sources_json(void) {
  @autoreleasepool {
    bool hasPerm = CGPreflightScreenCaptureAccess();
    bool supportsAudio = nebulaloom_sc_supports_system_audio();

    if (@available(macOS 12.3, *)) {
      if (!hasPerm) {
        return ol_json_string(@{
          @"supported" : @YES,
          @"hasPermission" : @NO,
          @"supportsSystemAudio" : @(supportsAudio),
          @"sources" : @[]
        });
      }

      __block SCShareableContent *capturedContent = nil;
      __block NSError *capturedErr = nil;
      dispatch_semaphore_t sem = dispatch_semaphore_create(0);

      [SCShareableContent getShareableContentExcludingDesktopWindows:YES
                                                 onScreenWindowsOnly:YES
                                                   completionHandler:^(SCShareableContent *content, NSError *error) {
                                                     capturedContent = content;
                                                     capturedErr = error;
                                                     dispatch_semaphore_signal(sem);
                                                   }];

      dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5 * NSEC_PER_SEC));
      if (dispatch_semaphore_wait(sem, timeout) != 0 || !capturedContent) {
        return ol_json_string(@{
          @"supported" : @YES,
          @"hasPermission" : @(capturedErr == nil ? hasPerm : NO),
          @"supportsSystemAudio" : @(supportsAudio),
          @"error" : capturedErr ? capturedErr.localizedDescription : @"Timeout listing screen sources",
          @"sources" : @[]
        });
      }

      NSMutableArray<NSMutableDictionary *> *sources = [NSMutableArray array];
      CGDirectDisplayID mainDisplayId = CGMainDisplayID();

      NSArray<SCDisplay *> *sortedDisplays = [capturedContent.displays
          sortedArrayUsingComparator:^NSComparisonResult(SCDisplay *a, SCDisplay *b) {
            if (a.displayID == mainDisplayId) return NSOrderedAscending;
            if (b.displayID == mainDisplayId) return NSOrderedDescending;
            return a.displayID < b.displayID ? NSOrderedAscending : NSOrderedDescending;
          }];

      NSMutableArray<id> *thumbTargets = [NSMutableArray array];
      NSMutableArray<NSMutableDictionary *> *thumbEntries = [NSMutableArray array];

      NSUInteger dispIdx = 0;
      for (SCDisplay *disp in sortedDisplays) {
        dispIdx++;
        BOOL isMain = (disp.displayID == mainDisplayId);
        NSString *title = isMain
                              ? [NSString stringWithFormat:@"桌面 %lu（主屏幕）", (unsigned long)dispIdx]
                              : [NSString stringWithFormat:@"外接显示器 %lu", (unsigned long)dispIdx];
        NSMutableDictionary *entry = [@{
          @"id" : [NSString stringWithFormat:@"display:%u", (unsigned int)disp.displayID],
          @"kind" : @"display",
          @"targetId" : @((uint64_t)disp.displayID),
          @"title" : title,
          @"appName" : isMain ? @"主显示器" : @"扩展显示器",
          @"width" : @((int)disp.width),
          @"height" : @((int)disp.height),
          @"isMain" : @(isMain),
          @"thumbnail" : @""
        } mutableCopy];
        [sources addObject:entry];
        [thumbTargets addObject:disp];
        [thumbEntries addObject:entry];
      }

      pid_t selfPid = getpid();
      NSSet<NSString *> *ignoredBundles = [NSSet setWithArray:@[
        @"com.apple.dock",
        @"com.apple.controlcenter",
        @"com.apple.notificationcenterui",
        @"com.apple.WindowManager",
        @"com.apple.Spotlight",
        @"com.apple.systemuiserver",
        @"com.apple.loginwindow"
      ]];

      NSUInteger windowCount = 0;
      for (SCWindow *win in capturedContent.windows) {
        if (win.windowLayer != 0) continue;
        if (win.frame.size.width < 180 || win.frame.size.height < 120) continue;
        SCRunningApplication *app = win.owningApplication;
        if (!app) continue;
        if (app.processID == selfPid) continue;
        if (app.bundleIdentifier && [ignoredBundles containsObject:app.bundleIdentifier]) continue;

        NSString *appName = app.applicationName.length > 0 ? app.applicationName : @"Application";
        NSString *title = win.title.length > 0 ? win.title : appName;

        NSMutableDictionary *entry = [@{
          @"id" : [NSString stringWithFormat:@"window:%u", (unsigned int)win.windowID],
          @"kind" : @"window",
          @"targetId" : @((uint64_t)win.windowID),
          @"title" : title,
          @"appName" : appName,
          @"bundleId" : app.bundleIdentifier ?: @"",
          @"width" : @((int)win.frame.size.width),
          @"height" : @((int)win.frame.size.height),
          @"isMain" : @NO,
          @"thumbnail" : @""
        } mutableCopy];
        [sources addObject:entry];
        if (windowCount < 14) {
          [thumbTargets addObject:win];
          [thumbEntries addObject:entry];
        }
        windowCount++;
        if (windowCount >= 24) break;
      }

      if (@available(macOS 14.0, *)) {
        dispatch_group_t grp = dispatch_group_create();
        NSUInteger count = thumbTargets.count;
        for (NSUInteger i = 0; i < count; i++) {
          id target = thumbTargets[i];
          NSMutableDictionary *entry = thumbEntries[i];
          SCContentFilter *filter = nil;
          double srcW = [entry[@"width"] doubleValue];
          double srcH = [entry[@"height"] doubleValue];
          if ([target isKindOfClass:[SCDisplay class]]) {
            filter = [[SCContentFilter alloc] initWithDisplay:(SCDisplay *)target excludingWindows:@[]];
          } else if ([target isKindOfClass:[SCWindow class]]) {
            filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:(SCWindow *)target];
          }
          if (!filter) continue;

          SCStreamConfiguration *tcfg = [[SCStreamConfiguration alloc] init];
          double scale = (srcW > 0) ? MIN(1.0, 320.0 / srcW) : 0.25;
          int tw = MAX(120, ((int)llround(srcW * scale)) & ~1);
          int th = MAX(80, ((int)llround(srcH * scale)) & ~1);
          tcfg.width = (size_t)tw;
          tcfg.height = (size_t)th;
          tcfg.scalesToFit = YES;
          tcfg.showsCursor = NO;

          dispatch_group_enter(grp);
          [SCScreenshotManager captureImageWithFilter:filter
                                        configuration:tcfg
                                    completionHandler:^(CGImageRef image, NSError * _Nullable error) {
                                      (void)error;
                                      if (image) {
                                        NSString *url = ol_cgimage_to_jpeg_data_url(image, 0.62);
                                        if (url.length > 0) {
                                          @synchronized(entry) {
                                            entry[@"thumbnail"] = url;
                                          }
                                        }
                                      }
                                      dispatch_group_leave(grp);
                                    }];
        }
        dispatch_group_wait(grp, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.5 * NSEC_PER_SEC)));
      }

      return ol_json_string(@{
        @"supported" : @YES,
        @"hasPermission" : @YES,
        @"supportsSystemAudio" : @(supportsAudio),
        @"sources" : sources
      });
    }

    return ol_json_string(@{
      @"supported" : @NO,
      @"hasPermission" : @(hasPerm),
      @"supportsSystemAudio" : @NO,
      @"sources" : @[]
    });
  }
}

API_AVAILABLE(macos(12.3))
@interface NebulaLoomStreamDelegate : NSObject <SCStreamOutput, SCStreamDelegate>
@property(nonatomic, strong) CIContext *ciContext;
@property(nonatomic, assign) CGColorSpaceRef colorSpace;
@property(nonatomic, assign) double jpegQuality;
@property(nonatomic, assign) NebulaLoomVideoCallback videoCb;
@property(nonatomic, assign) NebulaLoomAudioCallback audioCb;
@property(nonatomic, assign) NebulaLoomStopCallback stopCb;
@property(nonatomic, assign) atomic_bool encodingVideo;
@property(nonatomic, assign) atomic_bool stopped;
- (void)markStopped;
@end

@implementation NebulaLoomStreamDelegate

- (instancetype)initWithQuality:(double)quality
                        videoCb:(NebulaLoomVideoCallback)vcb
                        audioCb:(NebulaLoomAudioCallback)acb
                         stopCb:(NebulaLoomStopCallback)scb {
  self = [super init];
  if (self) {
    _ciContext = [CIContext contextWithOptions:@{
      kCIContextUseSoftwareRenderer : @NO
    }];
    _colorSpace = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    _jpegQuality = quality;
    _videoCb = vcb;
    _audioCb = acb;
    _stopCb = scb;
    atomic_init(&_encodingVideo, false);
    atomic_init(&_stopped, false);
  }
  return self;
}

- (void)markStopped {
  atomic_store(&_stopped, true);
}

- (void)dealloc {
  if (_colorSpace) {
    CGColorSpaceRelease(_colorSpace);
    _colorSpace = NULL;
  }
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  (void)stream;
  bool expected = false;
  if (atomic_compare_exchange_strong(&_stopped, &expected, true)) {
    if (_stopCb) {
      NSString *msg = error ? error.localizedDescription : @"stream_stopped";
      _stopCb(msg.UTF8String ?: "stream_stopped");
    }
  }
}

- (void)handleVideoSampleBuffer:(CMSampleBufferRef)sampleBuffer {
  if (atomic_load(&_stopped) || !_videoCb) return;

  CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
  if (attachments && CFArrayGetCount(attachments) > 0) {
    CFDictionaryRef att = (CFDictionaryRef)CFArrayGetValueAtIndex(attachments, 0);
    if (att) {
      CFNumberRef statusVal = (CFNumberRef)CFDictionaryGetValue(att, SCStreamFrameInfoStatus);
      if (statusVal) {
        NSInteger status = 0;
        CFNumberGetValue(statusVal, kCFNumberNSIntegerType, &status);
        if (status != SCFrameStatusComplete) {
          return;
        }
      }
    }
  }

  CVImageBufferRef pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer);
  if (!pixelBuffer) return;

  bool expected = false;
  if (!atomic_compare_exchange_strong(&_encodingVideo, &expected, true)) {
    return;
  }

  @autoreleasepool {
    int w = (int)CVPixelBufferGetWidth(pixelBuffer);
    int h = (int)CVPixelBufferGetHeight(pixelBuffer);
    if (w > 0 && h > 0) {
      CIImage *ciImage = [CIImage imageWithCVPixelBuffer:pixelBuffer];
      if (ciImage && _ciContext && _colorSpace) {
        NSData *jpegData = [_ciContext
            JPEGRepresentationOfImage:ciImage
                           colorSpace:_colorSpace
                              options:@{
                                (__bridge NSString *)kCGImageDestinationLossyCompressionQuality : @(_jpegQuality)
                              }];
        if (jpegData && jpegData.length > 0) {
          NSString *b64 = [jpegData base64EncodedStringWithOptions:0];
          if (b64.length > 0 && !atomic_load(&_stopped)) {
            _videoCb(b64.UTF8String, w, h);
          }
        }
      }
    }
  }
  atomic_store(&_encodingVideo, false);
}

- (void)handleAudioSampleBuffer:(CMSampleBufferRef)sampleBuffer {
  if (atomic_load(&_stopped) || !_audioCb) return;
  CMFormatDescriptionRef fmt = CMSampleBufferGetFormatDescription(sampleBuffer);
  if (!fmt) return;
  const AudioStreamBasicDescription *asbd = CMAudioFormatDescriptionGetStreamBasicDescription(fmt);
  if (!asbd || asbd->mFormatID != kAudioFormatLinearPCM) return;

  CMItemCount numFrames = CMSampleBufferGetNumSamples(sampleBuffer);
  if (numFrames <= 0) return;

  int sampleRate = (int)llround(asbd->mSampleRate > 0 ? asbd->mSampleRate : 48000.0);
  int channels = (int)(asbd->mChannelsPerFrame > 0 ? asbd->mChannelsPerFrame : 2);
  bool isFloat = (asbd->mFormatFlags & kAudioFormatFlagIsFloat) != 0;
  bool isNonInterleaved = (asbd->mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0;

  size_t ablSize = 0;
  OSStatus st = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
      sampleBuffer, &ablSize, NULL, 0, NULL, NULL, 0, NULL);
  if (st != noErr || ablSize == 0) return;

  AudioBufferList *abl = (AudioBufferList *)malloc(ablSize);
  if (!abl) return;
  CMBlockBufferRef blockBuf = NULL;

  st = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
      sampleBuffer,
      NULL,
      abl,
      ablSize,
      NULL,
      NULL,
      kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
      &blockBuf);

  if (st == noErr && abl->mNumberBuffers > 0) {
    int outChannels = 2;
    size_t outBytes = (size_t)numFrames * (size_t)outChannels * sizeof(int16_t);
    int16_t *pcm = (int16_t *)malloc(outBytes);
    if (pcm) {
      if (isFloat && isNonInterleaved) {
        const float *ch0 = (const float *)abl->mBuffers[0].mData;
        const float *ch1 = (abl->mNumberBuffers > 1 && abl->mBuffers[1].mData)
                               ? (const float *)abl->mBuffers[1].mData
                               : ch0;
        if (ch0) {
          for (CMItemCount i = 0; i < numFrames; i++) {
            float l = ch0[i];
            float r = ch1 ? ch1[i] : l;
            if (l > 1.0f) l = 1.0f;
            if (l < -1.0f) l = -1.0f;
            if (r > 1.0f) r = 1.0f;
            if (r < -1.0f) r = -1.0f;
            pcm[i * 2] = (int16_t)(l * 32767.0f);
            pcm[i * 2 + 1] = (int16_t)(r * 32767.0f);
          }
        }
      } else if (isFloat && !isNonInterleaved) {
        const float *src = (const float *)abl->mBuffers[0].mData;
        if (src) {
          for (CMItemCount i = 0; i < numFrames; i++) {
            float l = src[i * channels];
            float r = (channels > 1) ? src[i * channels + 1] : l;
            if (l > 1.0f) l = 1.0f;
            if (l < -1.0f) l = -1.0f;
            if (r > 1.0f) r = 1.0f;
            if (r < -1.0f) r = -1.0f;
            pcm[i * 2] = (int16_t)(l * 32767.0f);
            pcm[i * 2 + 1] = (int16_t)(r * 32767.0f);
          }
        }
      } else {
        const int16_t *src = (const int16_t *)abl->mBuffers[0].mData;
        if (src) {
          for (CMItemCount i = 0; i < numFrames; i++) {
            int16_t l = src[i * channels];
            int16_t r = (channels > 1) ? src[i * channels + 1] : l;
            pcm[i * 2] = l;
            pcm[i * 2 + 1] = r;
          }
        }
      }

      @autoreleasepool {
        NSData *pcmData = [NSData dataWithBytesNoCopy:pcm length:outBytes freeWhenDone:YES];
        NSString *b64 = [pcmData base64EncodedStringWithOptions:0];
        if (b64.length > 0 && !atomic_load(&_stopped)) {
          _audioCb(b64.UTF8String, sampleRate, outChannels);
        }
      }
    }
  }

  if (blockBuf) CFRelease(blockBuf);
  free(abl);
}

- (void)stream:(SCStream *)stream
    didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer
                   ofType:(SCStreamOutputType)type {
  (void)stream;
  if (!CMSampleBufferIsValid(sampleBuffer)) return;
  if (type == SCStreamOutputTypeScreen) {
    [self handleVideoSampleBuffer:sampleBuffer];
  } else if (@available(macOS 13.0, *)) {
    if (type == SCStreamOutputTypeAudio) {
      [self handleAudioSampleBuffer:sampleBuffer];
    }
  }
}

@end

static id g_activeStream = nil;
static id g_activeDelegate = nil;
static dispatch_queue_t g_videoQueue = nil;
static dispatch_queue_t g_audioQueue = nil;
static NSObject *g_streamLock = nil;

static NSObject *ol_lock(void) {
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    g_streamLock = [[NSObject alloc] init];
  });
  return g_streamLock;
}

void nebulaloom_sc_stop_capture(void) {
  @autoreleasepool {
    if (@available(macOS 12.3, *)) {
      SCStream *streamToStop = nil;
      NebulaLoomStreamDelegate *delegateToStop = nil;
      @synchronized(ol_lock()) {
        streamToStop = (SCStream *)g_activeStream;
        delegateToStop = (NebulaLoomStreamDelegate *)g_activeDelegate;
        g_activeStream = nil;
        g_activeDelegate = nil;
      }
      if (delegateToStop) {
        [delegateToStop markStopped];
      }
      if (streamToStop) {
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        [streamToStop stopCaptureWithCompletionHandler:^(NSError * _Nullable error) {
          (void)error;
          dispatch_semaphore_signal(sem);
        }];
        dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2 * NSEC_PER_SEC)));
      }
    }
  }
}

char *nebulaloom_sc_start_capture(const char *kind_c,
                                uint64_t target_id,
                                int max_dim,
                                int fps,
                                int quality,
                                bool share_audio,
                                NebulaLoomVideoCallback video_cb,
                                NebulaLoomAudioCallback audio_cb,
                                NebulaLoomStopCallback stop_cb,
                                int *out_width,
                                int *out_height,
                                bool *out_audio_active) {
  @autoreleasepool {
    if (out_width) *out_width = 0;
    if (out_height) *out_height = 0;
    if (out_audio_active) *out_audio_active = false;

    if (@available(macOS 12.3, *)) {
      if (!CGPreflightScreenCaptureAccess()) {
        CGRequestScreenCaptureAccess();
        return strdup("请先在「系统设置 → 隐私与安全性 → 录屏与系统录音」允许 NebulaLoom 权限后重试");
      }

      nebulaloom_sc_stop_capture();

      NSString *kind = kind_c ? [NSString stringWithUTF8String:kind_c] : @"display";
      int clampedMaxDim = MAX(640, MIN(2560, max_dim > 0 ? max_dim : 1920));
      int clampedFps = MAX(8, MIN(30, fps > 0 ? fps : 15));
      double clampedQuality = MAX(0.60, MIN(0.95, (quality > 0 ? quality : 90) / 100.0));

      __block SCShareableContent *content = nil;
      __block NSError *contentErr = nil;
      dispatch_semaphore_t sem = dispatch_semaphore_create(0);
      [SCShareableContent getShareableContentExcludingDesktopWindows:YES
                                                 onScreenWindowsOnly:YES
                                                   completionHandler:^(SCShareableContent *c, NSError *err) {
                                                     content = c;
                                                     contentErr = err;
                                                     dispatch_semaphore_signal(sem);
                                                   }];
      if (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5 * NSEC_PER_SEC))) != 0 || !content) {
        return ol_strdup_nsstring(contentErr ? contentErr.localizedDescription : @"获取可共享屏幕/窗口失败");
      }

      SCContentFilter *filter = nil;
      double srcW = 1920.0;
      double srcH = 1080.0;

      if ([kind isEqualToString:@"window"]) {
        SCWindow *foundWin = nil;
        for (SCWindow *w in content.windows) {
          if ((uint64_t)w.windowID == target_id) {
            foundWin = w;
            break;
          }
        }
        if (!foundWin) {
          return strdup("目标窗口已关闭或不可用，请刷新窗口列表后重试");
        }
        filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:foundWin];
        srcW = foundWin.frame.size.width * 2.0;
        srcH = foundWin.frame.size.height * 2.0;
      } else {
        SCDisplay *foundDisp = nil;
        for (SCDisplay *d in content.displays) {
          if ((uint64_t)d.displayID == target_id) {
            foundDisp = d;
            break;
          }
        }
        if (!foundDisp && content.displays.count > 0) {
          foundDisp = content.displays[0];
        }
        if (!foundDisp) {
          return strdup("未检测到可共享的显示器");
        }
        filter = [[SCContentFilter alloc] initWithDisplay:foundDisp excludingWindows:@[]];
        srcW = (double)foundDisp.width;
        srcH = (double)foundDisp.height;
      }

      double longest = MAX(srcW, srcH);
      double scale = (longest > clampedMaxDim) ? ((double)clampedMaxDim / longest) : 1.0;
      int capW = MAX(256, ((int)llround(srcW * scale)) & ~15);
      int capH = MAX(256, ((int)llround(srcH * scale)) & ~15);

      SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
      cfg.width = (size_t)capW;
      cfg.height = (size_t)capH;
      cfg.minimumFrameInterval = CMTimeMake(1, clampedFps);
      cfg.pixelFormat = kCVPixelFormatType_32BGRA;
      cfg.queueDepth = 4;
      cfg.showsCursor = YES;
      cfg.scalesToFit = YES;

      bool audioEnabled = false;
      if (share_audio && audio_cb) {
        if (@available(macOS 13.0, *)) {
          cfg.capturesAudio = YES;
          cfg.excludesCurrentProcessAudio = YES;
          cfg.sampleRate = 48000;
          cfg.channelCount = 2;
          audioEnabled = true;
        }
      }

      NebulaLoomStreamDelegate *delegate =
          [[NebulaLoomStreamDelegate alloc] initWithQuality:clampedQuality
                                                  videoCb:video_cb
                                                  audioCb:audioEnabled ? audio_cb : NULL
                                                   stopCb:stop_cb];
      SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:cfg delegate:delegate];

      if (!g_videoQueue) {
        g_videoQueue = dispatch_queue_create("com.nebulaloom.sc.video", DISPATCH_QUEUE_SERIAL);
      }
      if (!g_audioQueue) {
        g_audioQueue = dispatch_queue_create("com.nebulaloom.sc.audio", DISPATCH_QUEUE_SERIAL);
      }

      NSError *addErr = nil;
      if (![stream addStreamOutput:delegate type:SCStreamOutputTypeScreen sampleHandlerQueue:g_videoQueue error:&addErr]) {
        return ol_strdup_nsstring(addErr ? addErr.localizedDescription : @"添加视频采集输出失败");
      }

      if (audioEnabled) {
        if (@available(macOS 13.0, *)) {
          NSError *audioErr = nil;
          if (![stream addStreamOutput:delegate type:SCStreamOutputTypeAudio sampleHandlerQueue:g_audioQueue error:&audioErr]) {
            audioEnabled = false;
          }
        }
      }

      __block NSError *startErr = nil;
      dispatch_semaphore_t startSem = dispatch_semaphore_create(0);
      [stream startCaptureWithCompletionHandler:^(NSError * _Nullable err) {
        startErr = err;
        dispatch_semaphore_signal(startSem);
      }];

      if (dispatch_semaphore_wait(startSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5 * NSEC_PER_SEC))) != 0 || startErr) {
        return ol_strdup_nsstring(startErr ? startErr.localizedDescription : @"启动屏幕捕获超时");
      }

      @synchronized(ol_lock()) {
        g_activeStream = stream;
        g_activeDelegate = delegate;
      }

      if (out_width) *out_width = capW;
      if (out_height) *out_height = capH;
      if (out_audio_active) *out_audio_active = audioEnabled;
      return NULL;
    }

    return strdup("macOS ScreenCaptureKit 需要 macOS 12.3 或更高版本");
  }
}

// --- Native macOS UserNotifications (UNUserNotificationCenter) ---

@interface NebulaLoomNotificationDelegate : NSObject <UNUserNotificationCenterDelegate>
@end

@implementation NebulaLoomNotificationDelegate

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions options))completionHandler {
  (void)center;
  (void)notification;
  UNNotificationPresentationOptions opts =
      UNNotificationPresentationOptionBanner |
      UNNotificationPresentationOptionList |
      UNNotificationPresentationOptionSound;
  completionHandler(opts);
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
didReceiveNotificationResponse:(UNNotificationResponse *)response
         withCompletionHandler:(void (^)(void))completionHandler {
  (void)center;
  (void)response;
  dispatch_async(dispatch_get_main_queue(), ^{
    [NSApp activateIgnoringOtherApps:YES];
  });
  completionHandler();
}

@end

static NebulaLoomNotificationDelegate *g_notifDelegate = nil;

static UNUserNotificationCenter *ol_notification_center_if_bundled(void) {
  NSString *bundleId = [[NSBundle mainBundle] bundleIdentifier];
  if (!bundleId || bundleId.length == 0) {
    return nil;
  }
  UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    g_notifDelegate = [[NebulaLoomNotificationDelegate alloc] init];
    center.delegate = g_notifDelegate;
  });
  return center;
}

void nebulaloom_macos_request_notification_permission(void) {
  @autoreleasepool {
    UNUserNotificationCenter *center = ol_notification_center_if_bundled();
    if (!center) return;
    UNAuthorizationOptions opts =
        UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge;
    [center requestAuthorizationWithOptions:opts completionHandler:^(BOOL granted, NSError * _Nullable err) {
      (void)granted;
      (void)err;
    }];
  }
}

bool nebulaloom_macos_show_notification(const char *title_c, const char *body_c) {
  @autoreleasepool {
    UNUserNotificationCenter *center = ol_notification_center_if_bundled();
    if (!center) {
      return false;
    }
    NSString *title = title_c ? [NSString stringWithUTF8String:title_c] : @"NebulaLoom";
    NSString *body = body_c ? [NSString stringWithUTF8String:body_c] : @"";
    if (!title || title.length == 0) title = @"NebulaLoom";
    if (!body) body = @"";

    void (^postNow)(void) = ^{
      UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
      content.title = title;
      content.body = body;
      content.sound = [UNNotificationSound defaultSound];
      NSString *reqId = [[NSUUID UUID] UUIDString];
      UNNotificationRequest *req =
          [UNNotificationRequest requestWithIdentifier:reqId content:content trigger:nil];
      [center addNotificationRequest:req withCompletionHandler:^(NSError * _Nullable err) {
        (void)err;
      }];
    };

    [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
      if (settings.authorizationStatus == UNAuthorizationStatusAuthorized ||
          settings.authorizationStatus == UNAuthorizationStatusProvisional) {
        postNow();
      } else if (settings.authorizationStatus == UNAuthorizationStatusNotDetermined) {
        UNAuthorizationOptions opts =
            UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge;
        [center requestAuthorizationWithOptions:opts completionHandler:^(BOOL granted, NSError * _Nullable err) {
          (void)err;
          if (granted) {
            postNow();
          }
        }];
      }
    }];
    return true;
  }
}

void nebulaloom_macos_activate_app(void) {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (@available(macOS 14.0, *)) {
      [NSApp activate];
    } else {
      [NSApp activateIgnoringOtherApps:YES];
    }
  });
}
