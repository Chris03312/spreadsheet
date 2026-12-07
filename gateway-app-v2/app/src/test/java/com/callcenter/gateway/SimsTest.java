package com.callcenter.gateway;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.util.Arrays;
import java.util.List;

import org.junit.Test;

public class SimsTest {
    private static final List<Sims.SimCard> CARDS = Arrays.asList(
            new Sims.SimCard(7, 1, "TNT", "0912", "8963A"), new Sims.SimCard(3, 2, "Globe", "", "8963B"));

    private static int slot(String id, String... accounts) { return Sims.match(CARDS, Arrays.asList(accounts), id).slot; }

    @Test
    public void findsTheCallSim() {
        assertEquals(2, slot("8963B", "8963B", "8963A")); // by card, whatever the order
        assertEquals(1, slot("7", "3", "7"));             // by subscription number
        assertEquals(2, slot("other-b", "other-a", "other-b")); // by place in the list
    }

    @Test
    public void unknownRatherThanWrong() {
        assertNull(Sims.match(CARDS, Arrays.asList("sip", "x", "y"), "x")); // an extra account: places don't line up
        assertNull(Sims.match(CARDS, Arrays.asList("a", "b"), "gone"));
        assertNull(Sims.match(CARDS, Arrays.asList("a", "b"), ""));
    }
}
