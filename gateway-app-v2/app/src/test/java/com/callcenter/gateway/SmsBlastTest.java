package com.callcenter.gateway;

import static org.junit.Assert.assertEquals;

import java.util.Arrays;

import org.junit.Test;

public class SmsBlastTest {
    @Test
    public void parsesPastedNumbers() {
        assertEquals(Arrays.asList("09171234567", "09181234567", "+639191234567", "09201234567"),
                SmsBlast.parseNumbers("0917 123 4567\n0918-123-4567, +63 919 123 4567;09171234567\n123\n\n09201234567"));
    }

    @Test
    public void splitsALineOfNumbersBySpaces() {
        assertEquals(Arrays.asList("09171234567", "09181234567"), SmsBlast.parseNumbers("09171234567 09181234567"));
    }
}
