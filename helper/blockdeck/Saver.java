package blockdeck;

import java.io.File;
import java.lang.instrument.Instrumentation;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.*;
import java.util.concurrent.Executor;

/**
 * Asks a running Minecraft server to write its players to disk, and nothing else, every few seconds.
 * The save command writes the whole world as well, which freezes the game for a moment each time.
 * Loaded with -javaagent, so no mod is added to the server. If anything here fails it says so once and
 * stops; the server itself is never affected.
 */
public final class Saver {
    // The same two methods under the names used by plain Minecraft and NeoForge, by Fabric, and by older Forge.
    private static final String[] LIST = {"getPlayerList", "method_3760", "m_6846_"}, SAVE = {"saveAll", "method_14617", "m_11302_"};

    public static void premain(String args, final Instrumentation inst) {
        final String[] a = args.split("\\|", 2);
        Thread t = new Thread(new Runnable() { public void run() { try { work(Long.parseLong(a[0]) * 1000L, new File(a[1]), inst); } catch (Throwable e) { say("cannot save players: " + e); } } }, "BlockDeck player saver");
        t.setDaemon(true); t.start();
    }
    private static void say(String m) { System.out.println("[BlockDeck] " + m); }

    private static void work(long every, File pause, Instrumentation inst) throws Exception {
        Object server = null;
        for (int i = 0; server == null; i++) { if (i > 600) { say("cannot save players: the server was not found"); return; } Thread.sleep(1000); server = find(inst); }
        if (!(server instanceof Executor)) { say("cannot save players: this version is too old"); return; } // before 1.14
        final Method getList = named(server.getClass(), LIST); if (getList == null) { say("cannot save players: this version uses other names"); return; }
        Object list = null; while (list == null) { Thread.sleep(1000); list = getList.invoke(server); }
        final Method save = named(list.getClass(), SAVE); if (save == null) { say("cannot save players: this version uses other names"); return; }
        final Object players = list; final Throwable[] bad = new Throwable[1]; final long[] took = {-1}; boolean told = false;
        while (bad[0] == null) {
            Thread.sleep(every); if (pause.exists()) continue;
            ((Executor) server).execute(new Runnable() { public void run() { long t = System.nanoTime(); try { save.invoke(players); } catch (Throwable e) { bad[0] = e; } took[0] = System.nanoTime() - t; } });
            if (!told && took[0] >= 0 && bad[0] == null) { told = true; say("saving players every " + every / 1000 + " seconds"); }
        }
        say("cannot save players: " + (bad[0].getCause() != null ? bad[0].getCause() : bad[0]));
    }
    private static Method named(Class<?> c, String[] names) { for (String n : names) for (Method m : c.getMethods()) if (m.getName().equals(n) && m.getParameterTypes().length == 0) { m.setAccessible(true); return m; } return null; }

    /** Every dedicated server registers a "stop cleanly" hook with Java, and that hook holds the server. */
    private static Object find(Instrumentation inst) throws Exception {
        Class<?> hooks = Class.forName("java.lang.ApplicationShutdownHooks"); open(inst, hooks);
        Field f = hooks.getDeclaredField("hooks"); f.setAccessible(true); Map<?, ?> all = (Map<?, ?>) f.get(null); if (all == null) return null;
        for (Object hook : new ArrayList<Object>(all.keySet())) for (Class<?> c = hook.getClass(); c != null && c != Thread.class; c = c.getSuperclass()) for (Field g : c.getDeclaredFields()) {
            try { open(inst, c); g.setAccessible(true); Object v = g.get(hook); for (Class<?> k = v == null ? null : v.getClass(); k != null; k = k.getSuperclass()) if (k.getName().equals("net.minecraft.server.MinecraftServer")) return v; } catch (Throwable skip) { /* not this one */ }
        }
        return null;
    }
    /** Java 9 and later lock packages away; an agent may open one for itself. Older Java has nothing to open. */
    private static void open(Instrumentation inst, Class<?> c) {
        try {
            Class<?> module = Class.forName("java.lang.Module"); Method of = Class.class.getMethod("getModule"); Object theirs = of.invoke(c), mine = of.invoke(Saver.class);
            if (!(Boolean) module.getMethod("isNamed").invoke(theirs)) return;
            Instrumentation.class.getMethod("redefineModule", module, Set.class, Map.class, Map.class, Set.class, Map.class).invoke(inst, theirs, Collections.emptySet(), Collections.emptyMap(), Collections.singletonMap(c.getPackage().getName(), Collections.singleton(mine)), Collections.emptySet(), Collections.emptyMap());
        } catch (Throwable old) { /* nothing to open */ }
    }
}
