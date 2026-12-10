package com.nebulaloom.mobile;

import org.junit.Test;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class ScreenShareGeometryTest {

    @Test
    public void phoneRotationSwapsPhysicalDimensionsInLandscape() {
        int[] portrait = ScreenShareGeometry.computeRotatedDisplaySize(1080, 2400, ScreenShareGeometry.ROTATION_0);
        assertArrayEquals(new int[] { 1080, 2400 }, portrait);

        int[] landscape90 = ScreenShareGeometry.computeRotatedDisplaySize(1080, 2400, ScreenShareGeometry.ROTATION_90);
        assertArrayEquals(new int[] { 2400, 1080 }, landscape90);

        int[] landscape270 = ScreenShareGeometry.computeRotatedDisplaySize(1080, 2400, ScreenShareGeometry.ROTATION_270);
        assertArrayEquals(new int[] { 2400, 1080 }, landscape270);
    }

    @Test
    public void tabletNaturalLandscapeSwapsCorrectlyInPortrait() {
        int[] natLandscape = ScreenShareGeometry.computeRotatedDisplaySize(2560, 1600, ScreenShareGeometry.ROTATION_0);
        assertArrayEquals(new int[] { 2560, 1600 }, natLandscape);

        int[] portrait90 = ScreenShareGeometry.computeRotatedDisplaySize(2560, 1600, ScreenShareGeometry.ROTATION_90);
        assertArrayEquals(new int[] { 1600, 2560 }, portrait90);
    }

    @Test
    public void detectsPureBlackLetterboxOnPortraitVideoFrame() {
        int w = 720;
        int h = 1600;
        boolean[] blackRows = new boolean[h];
        // Pure black top 550px and bottom 550px, centered 720x500 landscape video
        for (int y = 0; y < 550; y++) blackRows[y] = true;
        for (int y = 1050; y < h; y++) blackRows[y] = true;

        int[] crop = ScreenShareGeometry.detectPortraitLetterboxCrop(blackRows, w, h);
        assertNotNull(crop);
        assertEqualsMult16(crop[0]);
        assertEqualsMult16(crop[1]);
        assertTrue(crop[0] >= 544 && crop[0] <= 560);
        assertTrue(crop[1] >= 480 && crop[1] <= 512);
    }

    @Test
    public void scaledSizesAreAlways16PixelAligned() {
        int[] sz1 = ScreenShareGeometry.computeScaledEvenSize(1080, 2400, 440, 1080);
        assertEqualsMult16(sz1[0]);
        assertEqualsMult16(sz1[1]);

        int[] sz2 = ScreenShareGeometry.computeScaledEvenSize(2400, 1080, 440, 960);
        assertEqualsMult16(sz2[0]);
        assertEqualsMult16(sz2[1]);
    }

    @Test
    public void cropStabilizerRequiresConsecutiveFramesAndAbsorbsJitter() {
        ScreenShareGeometry.CropStabilizer stab = new ScreenShareGeometry.CropStabilizer();
        // Single dark/letterbox frame must not immediately resize canvas
        assertNull(stab.update(new int[] { 544, 496 }, 1600));
        assertNull(stab.update(new int[] { 544, 496 }, 1600));
        // 3rd consecutive frame locks cleanly
        int[] locked = stab.update(new int[] { 544, 496 }, 1600);
        assertNotNull(locked);
        assertArrayEquals(new int[] { 544, 496 }, locked);

        // Minor subtitle/dark-scene jitter within +-32px must keep EXACT locked dimensions
        int[] jittered = stab.update(new int[] { 528, 512 }, 1600);
        assertArrayEquals(new int[] { 544, 496 }, jittered);

        // Single brief full-screen flash does not drop lock
        assertArrayEquals(new int[] { 544, 496 }, stab.update(null, 1600));
        assertArrayEquals(new int[] { 544, 496 }, stab.update(null, 1600));
        // 3 consecutive non-letterbox frames cleanly release lock
        assertNull(stab.update(null, 1600));
    }

    @Test
    public void neverCropsNormalPortraitDarkModeUi() {
        assertTrue(ScreenShareGeometry.isNearPureBlackRgb(0xFF000000));
        assertFalse(ScreenShareGeometry.isNearPureBlackRgb(0xFF0B0F19));
        assertFalse(ScreenShareGeometry.isNearPureBlackRgb(0xFF020617));

        int w = 720;
        int h = 1600;
        boolean[] blackRows = new boolean[h]; // dark mode UI is NOT pure black
        assertNull(ScreenShareGeometry.detectPortraitLetterboxCrop(blackRows, w, h));
    }

    private static void assertEqualsMult16(int v) {
        assertTrue("Expected multiple of 16, got " + v, v % 16 == 0);
    }
}
