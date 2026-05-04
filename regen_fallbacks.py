#!/usr/bin/env python3
"""Regenerate fallback SVGs (no edges) using explicit SVO sentences."""

import json, os, re, time
import urllib.request

WIKI_DIR = "data/atari_dqn/wiki/"
NARR_JSON = "data/atari_dqn/narration_images.json"
API_URL = "http://localhost:8003/render"

# Explicit SVO sentences using verbs in SVGGPT's VERB_RELATION_MAP:
# uses/utilize → used_for, causes/leads → causes, requires/needs → requires,
# reduces → reduces_to, measures/equals → measures, contains/includes → contains,
# has → attribute_of, follows → sequence, resembles → similar_to, opposes → opposes
TERM_SENTENCES = {
    "deep learning": "Deep learning uses neural networks to extract high-level features from raw input data.",
    "control policy": "A control policy uses Q-values to select optimal actions for the agent.",
    "feature representation": "Feature representation requires high-level abstractions to generalize across game states.",
    "convolutional network": "A convolutional network uses shared weight filters to process visual inputs.",
    "multilayer perceptron": "A multilayer perceptron uses nonlinear hidden layers to approximate value functions.",
    "sensory data": "Sensory data contains raw pixel observations that require preprocessing before training.",
    "scalar reward signal": "The scalar reward signal measures the agent's performance after each action.",
    "delay": "Delay requires the agent to associate past actions with future rewards.",
    "actions": "Actions cause state transitions and require reward feedback from the environment.",
    "rewards": "Rewards measure the quality of actions taken by the agent in the environment.",
    "timesteps": "Timesteps contain the agent's observations, actions, and rewards during gameplay.",
    "independence": "Independence requires training samples to come from different uncorrelated time steps.",
    "data distribution": "The data distribution contains state transitions that change as the agent learns new behaviours.",
    "algorithm": "The algorithm uses experience replay to reduce correlations in training data.",
    "behaviours": "New behaviours cause the data distribution to shift during reinforcement learning.",
    "fixed distribution": "A fixed distribution requires training data to remain statistically stationary.",
    "control policies": "Control policies use Q-values to select optimal actions across different game states.",
    "raw video data": "Raw video data contains pixel frames captured directly from the Atari emulator.",
    "weights": "Weights require gradient updates to minimize the temporal difference prediction error.",
    "training": "Training uses minibatches of experience to update neural network weights.",
    "action": "An action causes a state transition and produces an immediate reward.",
    "action-value function": "The action-value function measures the expected cumulative reward for state-action pairs.",
    "agent": "The agent uses a learned policy to select actions that maximize future rewards.",
    "behaviour distribution": "The behaviour distribution contains correlated sequences of experience that require decorrelation.",
    "convergence": "Convergence requires Q-values to reach their optimal fixed point through iterative updates.",
    "correlated data": "Correlated data causes instability and divergence in neural network training.",
    "current screen": "The current screen contains pixel information representing the current game state.",
    "current situation": "The current situation requires the agent to select the action with maximum Q-value.",
    "emulator": "The emulator uses the game ROM to produce screen observations and reward signals.",
    "emulator states": "Emulator states contain internal variables that fully describe the current game situation.",
    "environment": "The environment contains states and produces reward signals for agent actions.",
    "expectations": "Expectations measure the average future rewards under the current learned policy.",
    "expected return": "Expected return measures the cumulative discounted reward obtained from a given state.",
    "expected value": "Expected value measures the probability-weighted average outcome of future rewards.",
    "experience replay": "Experience replay uses random sampling from memory to reduce data correlations.",
    "finite number": "A finite number of legal game actions requires the agent to select exactly one.",
    "function approximator": "A function approximator uses parameters to represent the Q-value function over states.",
    "game score": "The game score measures the cumulative reward earned by the agent during play.",
    "game strategies": "Game strategies require the agent to plan multi-step sequences of actions.",
    "games": "Games require the agent to maximize the score through learned optimal play.",
    "generalisation": "Generalisation requires the network to produce accurate Q-values for unseen game states.",
    "identity": "Identity requires the target network weights to remain fixed during Q-value updates.",
    "image": "An image contains pixel values that represent the current visual game state.",
    "images": "Images contain visual information that the convolutional network processes as input.",
    "internal state": "Internal state contains hidden emulator variables that include all information about the game.",
    "iteration": "Iteration uses repeated Bellman updates to improve Q-value estimates over time.",
    "iterative update": "Iterative update uses gradient descent to minimize the temporal difference error.",
    "legal game actions": "Legal game actions require the agent to choose from a fixed restricted set.",
    "limit": "The convergence limit requires Q-values to satisfy the Bellman optimality equation.",
    "linear function approximator": "A linear function approximator uses weighted feature sums to estimate Q-values.",
    "max": "The max operation requires selecting the action with the highest predicted Q-value.",
    "minimisation": "Minimisation uses gradient descent to reduce the mean squared temporal difference error.",
    "network architecture": "Network architecture contains convolutional layers that feed into fully-connected layers.",
    "non-linear function approximator": "A non-linear function approximator uses deep neural networks to represent Q-values.",
    "non-stationary distributions": "Non-stationary distributions cause instability and divergence in Q-learning convergence.",
    "optimal value": "Optimal value requires iterative Bellman updates to converge to a fixed point.",
    "optimising": "Optimising uses stochastic gradient descent to update the weights toward optimal Q-values.",
    "parameters": "Parameters require gradient updates to minimize the loss between predicted and target Q-values.",
    "partially observed": "A partially observed environment requires the agent to use past frames as history.",
    "pixel values": "Pixel values contain raw color information from the Atari game screen.",
    "reward": "Reward measures the immediate feedback provided by the environment to the agent.",
    "samples": "Samples require random selection from the experience replay memory buffer.",
    "sequences of actions": "Sequences of actions require the agent to learn multi-step planning strategies.",
    "state representation": "State representation contains preprocessed pixel observations used as the network input.",
    "time-steps": "Time-steps contain the agent's observation, action, and reward tuples during play.",
    "training distribution": "Training distribution contains experience samples used to update network weights.",
    "transitions": "Transitions contain the state, action, reward, and next-state tuples stored in replay memory.",
    "value iteration": "Value iteration uses the Bellman equation to compute optimal action-value functions.",
    "xt": "xt contains the current image observation used as input at timestep t.",
}


def tight_viewbox(svg_text: str, pad: int = 20) -> str:
    text = re.sub(r'<defs>.*?</defs>', '', svg_text, flags=re.DOTALL)
    min_x = min_y = float('inf')
    max_x = max_y = float('-inf')

    for m in re.finditer(r'<rect[^>]+>', text):
        tag = m.group()
        def attr(name):
            ma = re.search(rf'\b{name}="([^"]+)"', tag)
            return float(ma.group(1)) if ma else None
        x, y, w, h = attr('x'), attr('y'), attr('width'), attr('height')
        if None not in (x, y, w, h):
            min_x = min(min_x, x); min_y = min(min_y, y)
            max_x = max(max_x, x + w); max_y = max(max_y, y + h)

    for m in re.finditer(r'<line[^>]+>', text):
        tag = m.group()
        def attr(name):
            ma = re.search(rf'\b{name}="([^"]+)"', tag)
            return float(ma.group(1)) if ma else None
        for x in [attr('x1'), attr('x2')]:
            if x is not None: min_x = min(min_x, x); max_x = max(max_x, x)
        for y in [attr('y1'), attr('y2')]:
            if y is not None: min_y = min(min_y, y); max_y = max(max_y, y)

    if min_x == float('inf'):
        return svg_text

    vx, vy = min_x - pad, min_y - pad
    vw = (max_x - min_x) + 2 * pad
    vh = (max_y - min_y) + 2 * pad
    svg_text = re.sub(r'\bwidth="[^"]+"', f'width="{vw:g}"', svg_text, count=1)
    svg_text = re.sub(r'\bheight="[^"]+"', f'height="{vh:g}"', svg_text, count=1)
    svg_text = re.sub(r'\bviewBox="[^"]+"', f'viewBox="{vx:g} {vy:g} {vw:g} {vh:g}"', svg_text, count=1)
    return svg_text


def call_api(text: str, uid: str) -> str | None:
    payload = json.dumps({"text": text, "utterance_id": uid}).encode()
    req = urllib.request.Request(API_URL, data=payload,
                                  headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            result = json.load(resp)
            return result.get("svg", "")
    except Exception as e:
        print(f"  API error: {e}")
        return None


def main():
    with open(NARR_JSON) as f:
        data = json.load(f)

    term_images = data["termImages"]
    fixed = 0
    still_fallback = 0

    for term, sentence in TERM_SENTENCES.items():
        info = term_images.get(term)
        if not info or info.get("source") != "generated":
            continue
        fpath = os.path.join(WIKI_DIR, info["file"])
        if not os.path.exists(fpath):
            continue
        with open(fpath) as f:
            current = f.read()
        if "<line " in current:
            continue  # already has edges, skip

        uid = "fallback_" + re.sub(r"[^a-z0-9]+", "_", term.lower())
        print(f"Regenerating: {term!r}")
        svg = call_api(sentence, uid)
        if not svg:
            print(f"  FAILED (no response)")
            still_fallback += 1
            continue

        if "<line " not in svg and "<path " not in svg:
            print(f"  Still no edges")
            still_fallback += 1
            continue

        svg = tight_viewbox(svg)
        with open(fpath, "w") as f:
            f.write(svg)
        print(f"  OK -> {info['file']}")
        fixed += 1
        time.sleep(0.1)

    print(f"\nFixed: {fixed}, still fallback: {still_fallback}")


if __name__ == "__main__":
    main()
